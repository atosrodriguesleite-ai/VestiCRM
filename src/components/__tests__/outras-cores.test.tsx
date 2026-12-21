// @vitest-environment jsdom
// Guarda RN-121
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { CriarOutrasCores } from "@/app/(app)/produtos/outras-cores";

/**
 * A JANELA "CRIAR EM OUTRAS CORES" (RN-121) — o comportamento: escolher a cor
 * mostra o que vai nascer (nome, código e SKU sugeridos, editáveis); o que a
 * pessoa VÊ é o que viaja; repetido trava o botão dizendo onde; a recusa do
 * servidor aparece na linha da cor; e depois de criar a janela diz o que falta.
 */

vi.mock("@/components/portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const produto = {
  id: "p1",
  name: "Decote Quadrada Com Manga",
  sku: "DQM - MARINHO",
  variants: ["P", "M"].map((size) => ({ color: "Marinho", size, sku: `DQM-MAR-${size}` })),
};
const cores = [
  { name: "Marinho", hex: "#001f3f" },
  { name: "Preto", hex: "#000000" },
  { name: "Verde Militar", hex: "#445533" },
  { name: "Verde Musgo", hex: "#556644" },
];

function abrir(onCriado = vi.fn()) {
  render(<CriarOutrasCores produto={produto} libraryColors={cores} onClose={vi.fn()} onCriado={onCriado} />);
  return onCriado;
}
const botaoCriar = () => screen.getByRole("button", { name: /Criar \d+ modelo|Escolha as cores/ });

describe("escolher as cores", () => {
  it("a cor que o modelo já é não é oferecida, e sem cor o botão não cria", () => {
    abrir();
    expect(screen.queryByRole("button", { name: /Marinho/ })).toBeNull();
    expect(botaoCriar()).toHaveProperty("disabled", true);
  });

  it("escolher a cor mostra nome, código e SKU sugeridos", () => {
    abrir();
    fireEvent.click(screen.getByRole("button", { name: /Preto/ }));
    expect((screen.getByLabelText("Código do modelo na cor Preto") as HTMLInputElement).value).toBe("DQM - PRETO");
    expect((screen.getByLabelText("Nome do modelo na cor Preto") as HTMLInputElement).value).toBe("Decote Quadrada Com Manga");
    expect((screen.getByLabelText("Sigla da cor Preto no SKU") as HTMLInputElement).value).toBe("PRE");
    expect(screen.getByText(/DQM-PRE-P · DQM-PRE-M/)).toBeTruthy();
    expect(botaoCriar().textContent).toContain("Criar 1 modelo");
  });

  it("cor escrita à mão entra na lista; a do próprio modelo é recusada", () => {
    abrir();
    const outra = screen.getByLabelText("Outra cor");
    fireEvent.change(outra, { target: { value: "marinho" } });
    fireEvent.click(screen.getByRole("button", { name: /Adicionar/ }));
    expect(screen.getByText("Este modelo já é desta cor.")).toBeTruthy();
    fireEvent.change(outra, { target: { value: "Terracota" } });
    fireEvent.click(screen.getByRole("button", { name: /Adicionar/ }));
    expect((screen.getByLabelText("Código do modelo na cor Terracota") as HTMLInputElement).value).toBe("DQM - TERRACOTA");
  });

  it("cor digitada que a loja já tem entra com a grafia da loja", () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Outra cor"), { target: { value: "preto" } });
    fireEvent.click(screen.getByRole("button", { name: /Adicionar/ }));
    expect(screen.getByLabelText("Código do modelo na cor Preto")).toBeTruthy();
    expect(screen.queryByLabelText("Código do modelo na cor preto")).toBeNull();
  });

  it("duas cores com a mesma sigla travam o botão até a pessoa trocar uma", () => {
    abrir();
    fireEvent.click(screen.getByRole("button", { name: /Verde Militar/ }));
    fireEvent.click(screen.getByRole("button", { name: /Verde Musgo/ }));
    expect(screen.getByText(/já existe\. Troque a sigla/)).toBeTruthy();
    expect(botaoCriar()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Sigla da cor Verde Musgo no SKU"), { target: { value: "MUS" } });
    expect(botaoCriar()).toHaveProperty("disabled", false);
    expect(screen.getByText(/DQM-MUS-P · DQM-MUS-M/)).toBeTruthy();
  });
});

describe("criar", () => {
  it("manda o que está na tela e, criado, diz o que falta em cada modelo", async () => {
    const pedido = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: true, criados: [{ id: "n1", nome: "Decote Quadrada Com Manga", codigo: "DQM-PT", cor: "Preto" }], semSku: false, encomendaNaoCopiada: false }),
        { status: 201 }
      )
    );
    vi.stubGlobal("fetch", pedido);
    const onCriado = abrir();
    fireEvent.click(screen.getByRole("button", { name: /Preto/ }));
    fireEvent.change(screen.getByLabelText("Código do modelo na cor Preto"), { target: { value: "DQM-PT" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(botaoCriar());
    await waitFor(() => expect(screen.getByText("1 modelo criado")).toBeTruthy());
    const [url, init] = pedido.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/products/p1/outras-cores");
    expect(JSON.parse(String(init.body))).toEqual({
      ativo: false,
      cores: [{ cor: "Preto", nome: "Decote Quadrada Com Manga", codigo: "DQM-PT", sigla: "PRE" }],
    });
    expect(screen.getByText(/Sem foto o modelo não aparece no catálogo/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Fechar" }).at(-1)!);
    expect(onCriado).toHaveBeenCalled();
  });

  it("a recusa do servidor aparece na linha da cor e some quando o campo muda", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "Algumas cores precisam de ajuste antes de criar.",
            recusas: [{ cor: "Preto", campo: "codigo", frase: 'Já existe um modelo com o código "DQM - PRETO".' }],
          }),
          { status: 409 }
        )
      )
    );
    abrir();
    fireEvent.click(screen.getByRole("button", { name: /Preto/ }));
    fireEvent.click(botaoCriar());
    await waitFor(() => expect(screen.getByText(/Já existe um modelo com o código/)).toBeTruthy());
    expect(botaoCriar()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Código do modelo na cor Preto"), { target: { value: "DQM - PRETO 2" } });
    expect(screen.queryByText(/Já existe um modelo com o código/)).toBeNull();
    expect(botaoCriar()).toHaveProperty("disabled", false);
  });
});
