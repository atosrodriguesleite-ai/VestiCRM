// @vitest-environment jsdom
// Guarda RN-060
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { SepararView } from "@/app/(app)/separacao/[orderId]/separar-view";

/**
 * A TELA DO BIPE SEM LEITOR (RN-060): tocar na peça marca a linha como
 * conferida na mão (fica verde), tocar de novo desmarca, e a marcação só
 * vale se o servidor registrou.
 */
const inicial = {
  orderId: "p1",
  numero: "#0486",
  cliente: "Renata",
  itens: [
    { variantId: "va", rotulo: "Regata Alça", detalhe: "Preto · M", codigo: "2000000001012", pedida: 30, bipada: 0, falta: 0 },
    { variantId: "vb", rotulo: "Regata Alça", detalhe: "Branco · G", codigo: "2000000001029", pedida: 2, bipada: 0, falta: 0 },
  ],
  quem: null,
  jaSeparadoEm: null,
  semCodigo: [],
};

type Chamada = { url: string; corpo: Record<string, unknown> };
let chamadas: Chamada[] = [];
let responder: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  chamadas = [];
  responder = () => new Response(JSON.stringify({ ok: true, faltas: 0, pecas: 0, naMao: 32, proximo: null }), { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      chamadas.push({ url, corpo: init?.body ? JSON.parse(String(init.body)) : {} });
      return responder(url);
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const linha = (nome: RegExp) => screen.getByRole("button", { name: nome });

describe("RN-060: separar sem leitor, com clique na peça", () => {
  it("o toque fecha a LINHA inteira como conferida na mão, e manda ao servidor só qual linha e marcar", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    const botao = linha(/Preto · M/);
    expect(botao.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(botao);
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/30 conferidas na mão/)).toBeTruthy();
    // o contador do topo diz que foi na mão, não "bipadas"
    expect(screen.getByText(/peças conferidas · 30 na mão/)).toBeTruthy();
    await waitFor(() => expect(chamadas.length).toBe(1));
    expect(chamadas[0].url).toBe("/api/etiquetas/separacao/p1/na-mao");
    expect(chamadas[0].corpo).toEqual({ variantId: "va", marcar: true, carimbo: null });
  });

  it("tocar de novo DESMARCA (erro na separação) e a linha volta a pedir as 30", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(linha(/Preto · M/));
    fireEvent.click(linha(/Preto · M/));
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText(/conferidas na mão/)).toBeNull();
    await waitFor(() => expect(chamadas.length).toBe(2));
    expect(chamadas[1].corpo).toMatchObject({ variantId: "va", marcar: false });
  });

  it("concluir só libera com TODAS as linhas marcadas, e espera os cliques chegarem ao servidor", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    const concluir = () => screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement;
    fireEvent.click(linha(/Preto · M/));
    expect(concluir().disabled).toBe(true);
    fireEvent.click(linha(/Branco · G/));
    expect(concluir().disabled).toBe(false);
    fireEvent.click(concluir());
    await waitFor(() => expect(screen.getByText(/32 peças conferidas na mão/)).toBeTruthy());
    expect(chamadas.map((c) => c.url.split("/").pop())).toEqual(["na-mao", "na-mao", "concluir"]);
  });

  it("marcação que o servidor NÃO registrou é desfeita na tela, com a frase", async () => {
    responder = () => new Response(JSON.stringify({ error: "Este pedido não está mais na fila." }), { status: 409 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(linha(/Preto · M/));
    await waitFor(() => expect(screen.getByText(/não está mais na fila/)).toBeTruthy());
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText(/conferidas na mão/)).toBeNull();
  });

  it("o foco NÃO fica na linha tocada: o Enter do leitor ativaria o botão e desmarcaria a peça", () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    const botao = linha(/Preto · M/);
    botao.focus();
    fireEvent.click(botao);
    expect(document.activeElement).not.toBe(linha(/Preto · M/));
  });

  it("a falta declarada e o clique chegam ao servidor NA ORDEM em que foram feitos (a falta não some)", async () => {
    // a falta demora; o clique feito logo depois não pode passar na frente
    responder = (url) =>
      url.endsWith("/falta")
        ? new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify({ ok: true }), { status: 200 })), 60))
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(screen.getAllByRole("button", { name: "não tem na arara" })[0]);
    fireEvent.change(screen.getByLabelText("Quantidade em falta"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "ok" }));
    fireEvent.click(linha(/Preto · M/));
    expect(screen.getByText(/26 conferidas na mão/)).toBeTruthy();
    await waitFor(() => expect(chamadas.length).toBe(2));
    expect(chamadas.map((c) => c.url.split("/").pop())).toEqual(["falta", "na-mao"]);
    expect(chamadas[0].corpo).toMatchObject({ variantId: "va", falta: 4 });
  });

  it("linha fechada pelo LEITOR não vira botão: o clique não desfaz bipe", () => {
    const comBipe = { ...inicial, itens: [{ ...inicial.itens[1], bipada: 2 }, inicial.itens[0]] };
    render(<SepararView inicial={comBipe} meuId="eu" />);
    expect(screen.queryByRole("button", { name: /Branco · G/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Preto · M/ })).toBeTruthy();
  });
});
