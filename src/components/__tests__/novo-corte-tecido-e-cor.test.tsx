// @vitest-environment jsdom
// Guarda RN-123
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { CortesView, type RollOption } from "@/app/(app)/producao/cortes/cortes-view";

/**
 * A JANELA "NOVO CORTE" (RN-123) — o comportamento: escolhe-se o TECIDO e
 * depois a COR (nenhuma opção mostra peso de rolo); os quilos digitados são
 * repartidos nos rolos da cor, do mais antigo para o mais novo, e é isso que
 * viaja para a porta; pedir mais do que há não sai da tela.
 */

vi.mock("@/components/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rolo = (id: string, fabricId: string, fabricName: string, color: string, kg: number, dia: string): RollOption => ({
  id,
  fabricId,
  fabricName,
  color,
  remainingKg: kg,
  yieldMPerKg: 2.4,
  widthM: 1.6,
  pricePerKg: 50,
  arrivedAt: `2026-12-${dia}T12:00:00.000Z`,
});
const rolls = [
  rolo("novo", "viva", "Viva Light Liso", "Vinho", 31.93, "20"),
  rolo("antigo", "viva", "Viva Light Liso", "Vinho", 10, "05"),
  rolo("azul", "viva", "Viva Light Liso", "Azul Céu", 28.27, "20"),
  rolo("sup", "suplex", "Suplex", "Preto", 7, "01"),
];

function abrir(resposta: { ok: boolean; status: number; corpo: unknown } = { ok: true, status: 201, corpo: {} }) {
  const pedidos: { url: string; corpo: unknown }[] = [];
  refresh.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") pedidos.push({ url, corpo: JSON.parse(String(init.body)) });
      return { ok: resposta.ok, status: resposta.status, json: async () => resposta.corpo } as Response;
    })
  );
  render(
    <CortesView
      cortes={[]}
      rolls={rolls}
      sobras={[]}
      faccaoMedia={null}
      settings={{ tables: [], operators: [], occurrenceTypes: [], costItems: [] }}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /Novo corte/ }));
  return pedidos;
}
const opcoes = (rotulo: string) =>
  [...(screen.getByLabelText(rotulo) as HTMLSelectElement).options].map((o) => o.textContent);

describe("novo corte: tecido e cor", () => {
  it("lista o TECIDO uma vez e as CORES dele — sem peso de rolo em opção nenhuma", () => {
    abrir();
    expect(opcoes("Tecido")).toEqual(["Suplex", "Viva Light Liso"]);
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    // dois rolos de Vinho são UMA cor
    expect(opcoes("Cor")).toEqual(["Azul Céu", "Vinho"]);
    expect([...opcoes("Tecido"), ...opcoes("Cor")].join(" ")).not.toMatch(/kg/);
    // o que há em estoque é dito à parte, somado
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    expect(screen.getByText("41,93 kg em estoque")).toBeTruthy();
  });

  it("os quilos são repartidos do rolo mais antigo para o mais novo, e é isso que viaja", async () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "12,5" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect((pedidos[0].corpo as { rolos: unknown }).rolos).toEqual([
      { rollId: "antigo", kg: 10 },
      { rollId: "novo", kg: 2.5 },
    ]);
  });

  it("'tudo' põe exatamente o que há da cor; pedir mais não sai da tela", async () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.click(screen.getByRole("button", { name: "tudo" }));
    expect((screen.getByLabelText("Quilos") as HTMLInputElement).value).toBe("41,93");
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(await screen.findByText(/há 41,93 kg em estoque e o corte pede 50,00 kg/)).toBeTruthy();
    expect(pedidos).toHaveLength(0);
  });

  it("passando por dois rolos, a linha DIZ de onde sai; num rolo só, não diz nada", () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "8" } });
    expect(screen.queryByText(/Sai de 2 rolos/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "12,5" } });
    expect(screen.getByText(/Sai de 2 rolos.*10,00 kg do.*2,50 kg do/)).toBeTruthy();
  });

  it("recusa por falta de saldo: mostra a frase e RECARREGA os saldos", async () => {
    abrir({ ok: false, status: 409, corpo: { error: "O rolo Viva Light Liso — Vinho tem só 3.00 kg disponíveis" } });
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(await screen.findByText(/tem só 3.00 kg/)).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("trocar o tecido troca as cores e zera os quilos (não leva o número para outro tecido)", () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    fireEvent.change(screen.getByLabelText("Quilos"), { target: { value: "9" } });
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "suplex" } });
    expect(opcoes("Cor")).toEqual(["Preto"]);
    expect((screen.getByLabelText("Quilos") as HTMLInputElement).value).toBe("");
  });
});
