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
  weightKg: kg,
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
/** escolhe o Vinho do Viva Light e põe a unidade em kg (a janela abre em rolos) */
function vinhoEmKg() {
  fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
  const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
  fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
  fireEvent.change(screen.getByLabelText("Unidade"), { target: { value: "kg" } });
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
    expect(screen.getByText(/Em estoque: 2 rolos · 41,93 kg/)).toBeTruthy();
  });

  it("os quilos são repartidos do rolo mais antigo para o mais novo, e é isso que viaja", async () => {
    const pedidos = abrir();
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "12,5" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect((pedidos[0].corpo as { rolos: unknown }).rolos).toEqual([
      { rollId: "antigo", kg: 10 },
      { rollId: "novo", kg: 2.5 },
    ]);
  });

  it("'tudo' põe exatamente o que há da cor; pedir mais não sai da tela", async () => {
    const pedidos = abrir();
    vinhoEmKg();
    fireEvent.click(screen.getByRole("button", { name: "tudo" }));
    expect((screen.getByLabelText("Quantidade") as HTMLInputElement).value).toBe("41,93");
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(await screen.findByText(/há 41,93 kg em estoque e o corte pede 50,00 kg/)).toBeTruthy();
    expect(pedidos).toHaveLength(0);
  });

  it("passando por dois rolos, a linha DIZ de onde sai; num rolo só, não diz nada", () => {
    abrir();
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "8" } });
    expect(screen.queryByText(/Sai de 2 rolos/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "12,5" } });
    expect(screen.getByText(/Sai de 2 rolos.*10,00 kg do.*2,50 kg do/)).toBeTruthy();
  });

  it("recusa por falta de saldo: mostra a frase e RECARREGA os saldos", async () => {
    abrir({ ok: false, status: 409, corpo: { error: "O rolo Viva Light Liso — Vinho tem só 3.00 kg disponíveis" } });
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(await screen.findByText(/tem só 3.00 kg/)).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("RN-124 · em ROLOS: '1,5 rolo' baixa o primeiro inteiro e metade do segundo", async () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    // a janela abre contando em rolos
    expect((screen.getByLabelText("Unidade") as HTMLSelectElement).value).toBe("rolos");
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1,5" } });
    expect(screen.getByText(/este corte baixa 25,965 kg/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect((pedidos[0].corpo as { rolos: unknown }).rolos).toEqual([
      { rollId: "antigo", kg: 10 },
      { rollId: "novo", kg: 15.965 },
    ]);
  });

  it("RN-125 · sobra pesada: o corte baixa os rolos MENOS a sobra, e ela fica no último rolo", async () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Sobrou (kg pesado)"), { target: { value: "3,2" } });
    expect(screen.getByText(/este corte baixa 38,73 kg \(41,93 kg dos rolos − 3,20 kg que voltam ao estoque\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    const corpo = pedidos[0].corpo as { rolos: unknown; notes: string };
    expect(corpo.rolos).toEqual([
      { rollId: "antigo", kg: 10 },
      { rollId: "novo", kg: 28.73 },
    ]);
    expect(corpo.notes).toContain("Sobra pesada que voltou ao estoque: Vinho 3,20 kg");
  });

  it("RN-125 · sobra maior que o que saiu dos rolos: a linha diz, e nada viaja", () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Sobrou (kg pesado)"), { target: { value: "12" } });
    expect(screen.getByText(/A sobra tem que ser menor que os 10,00 kg/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Criar corte/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(pedidos).toHaveLength(0);
  });

  it("RN-125 · em kg o campo da sobra não existe (os quilos já são os usados)", () => {
    abrir();
    vinhoEmKg();
    expect(screen.queryByLabelText("Sobrou (kg pesado)")).toBeNull();
  });

  it("RN-124 · mais rolos do que há: a linha diz, e nada viaja", () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "3" } });
    expect(screen.getByText("Só há 2 rolos desta cor.")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Criar corte/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(pedidos).toHaveLength(0);
  });

  it("RN-124 · folhas × vezes: a grade aparece, o corte nasce e as peças vão para a costura", async () => {
    const pedidos: { url: string; metodo: string; corpo: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method) pedidos.push({ url, metodo: init.method, corpo: JSON.parse(String(init.body)) });
        return { ok: true, status: 201, json: async () => ({ id: "corte1", code: 7, plannedKg: 20 }) } as Response;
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
    // cor 1: Viva Light Vinho, 7 folhas, 20 kg
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Folhas"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "20" } });
    // o risco: Baby Look P duas vezes e Alça M uma
    fireEvent.change(screen.getByLabelText("Modelo"), { target: { value: "Baby Look" } });
    fireEvent.change(screen.getByLabelText("Tamanho"), { target: { value: "P" } });
    fireEvent.change(screen.getByLabelText("Vezes no risco"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /outro modelo no risco/ }));
    // o modelo seguinte nasce com o mesmo nome (costuma ser outro tamanho)
    expect((screen.getAllByLabelText("Modelo")[1] as HTMLInputElement).value).toBe("Baby Look");
    fireEvent.change(screen.getAllByLabelText("Modelo")[1], { target: { value: "Alça" } });
    fireEvent.change(screen.getAllByLabelText("Tamanho")[1], { target: { value: "M" } });
    // 7 folhas × (2 + 1) = 21 peças
    expect(screen.getByText(/O que sai deste corte: 21 peças/)).toBeTruthy();
    const tabela = screen.getByRole("table", { name: "Peças por modelo e cor" });
    expect(tabela.textContent).toContain("Baby Look P ×2");
    expect([...tabela.querySelectorAll("tbody tr")].map((tr) => tr.lastElementChild?.textContent)).toEqual(["14", "7", "21"]);
    // o primeiro toque só CONFERE (o corte fecha e não se apaga): nada viaja
    fireEvent.click(screen.getByRole("button", { name: /Registrar corte · 21 peças/ }));
    expect(screen.getByRole("status").textContent).toMatch(/21 peças.*20 kg.*Vinho 20,00 kg.*não dá para apagar/);
    expect(pedidos).toHaveLength(0);
    // mexer em um número desfaz a conferência
    fireEvent.change(screen.getByLabelText("Folhas"), { target: { value: "8" } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.change(screen.getByLabelText("Folhas"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: /Registrar corte · 21 peças/ }));
    fireEvent.click(screen.getByRole("button", { name: "Está certo, registrar" }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[0]).toMatchObject({ url: "/api/producao/cortes", metodo: "POST" });
    expect(pedidos[0].corpo).toMatchObject({
      productName: "Baby Look + Alça",
      gradeInfo: "Baby Look P ×2 · Alça M",
      notes: "Folhas: Vinho 7 (7 folhas)",
    });
    expect(pedidos[1]).toMatchObject({ url: "/api/producao/cortes/corte1", metodo: "PATCH" });
    expect(pedidos[1].corpo).toEqual({
      action: "producao",
      usedKg: 20,
      items: [
        { name: "Baby Look", size: "P", color: "Vinho", pieces: 14 },
        { name: "Alça", size: "M", color: "Vinho", pieces: 7 },
      ],
      destinoSobra: "CORTAR_DEPOIS",
    });
  });

  it("RN-124 · com risco, cor sem folhas (ou folhas sem tecido) não registra — e diz qual", () => {
    const pedidos = abrir();
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Modelo"), { target: { value: "Baby Look" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/Vinho: diga quantas folhas desta cor/);
    expect(pedidos).toHaveLength(0);
  });

  it("RN-124 · a mesma cor em duas linhas não registra: manda juntar (achado da revisão)", () => {
    const pedidos = abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    const corVinho = (screen.getByLabelText("Cor") as HTMLSelectElement).options[1].value;
    fireEvent.change(screen.getByLabelText("Cor"), { target: { value: corVinho } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /outra cor neste corte/ }));
    // a linha nova nasce em OUTRA cor; a pessoa a troca para a mesma
    expect((screen.getAllByLabelText("Cor")[1] as HTMLSelectElement).value).not.toBe(corVinho);
    fireEvent.change(screen.getAllByLabelText("Cor")[1], { target: { value: corVinho } });
    fireEvent.change(screen.getAllByLabelText("Quantidade")[1], { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar corte/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/Vinho aparece em duas linhas/);
    expect(pedidos).toHaveLength(0);
  });

  it("RN-124 · as peças não entraram: diz o número do corte, não deixa criar de novo", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++;
        return n === 1
          ? ({ ok: true, status: 201, json: async () => ({ id: "c1", code: 12, plannedKg: 20 }) } as Response)
          : ({ ok: false, status: 400, json: async () => ({ error: "Dados inválidos" }) } as Response);
      })
    );
    render(
      <CortesView cortes={[]} rolls={rolls} sobras={[]} faccaoMedia={null} settings={{ tables: [], operators: [], occurrenceTypes: [], costItems: [] }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Novo corte/ }));
    vinhoEmKg();
    fireEvent.change(screen.getByLabelText("Folhas"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Modelo"), { target: { value: "Baby Look" } });
    const botao = screen.getByRole("button", { name: /Registrar corte · 7 peças/ }) as HTMLButtonElement;
    fireEvent.click(botao);
    fireEvent.click(screen.getByRole("button", { name: "Está certo, registrar" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/corte #000012 foi criado.*peças NÃO foram registradas/);
    expect(botao.disabled).toBe(true);
    expect(n).toBe(2);
  });

  it("trocar o tecido troca as cores e zera os quilos (não leva o número para outro tecido)", () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "viva" } });
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "9" } });
    fireEvent.change(screen.getByLabelText("Tecido"), { target: { value: "suplex" } });
    expect(opcoes("Cor")).toEqual(["Preto"]);
    expect((screen.getByLabelText("Quantidade") as HTMLInputElement).value).toBe("");
  });
});
