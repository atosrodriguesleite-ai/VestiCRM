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

// a LINHA é o botão sem aria-label; o − e o + da linha têm rótulo próprio
const linhas = (nome: RegExp) => screen.queryAllByRole("button", { name: nome }).filter((b) => !b.getAttribute("aria-label"));
const linha = (nome: RegExp) => {
  const [b] = linhas(nome);
  if (!b) throw new Error(`linha ${nome} não é botão`);
  return b;
};

describe("RN-060: separar sem leitor, com clique na peça", () => {
  it("o toque fecha a LINHA inteira como conferida na mão, e manda ao servidor a linha e quantas", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    const botao = linha(/Preto · M/);
    expect(botao.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(botao);
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByText(/30 conferidas na mão/).length).toBeGreaterThan(0);
    // o contador do topo diz que foi na mão, não "bipadas"
    expect(screen.getByText(/peças conferidas · 30 na mão/)).toBeTruthy();
    await waitFor(() => expect(chamadas.length).toBe(1));
    expect(chamadas[0].url).toBe("/api/etiquetas/separacao/p1/na-mao");
    expect(chamadas[0].corpo).toEqual({ variantId: "va", quantidade: 30, marcar: true, carimbo: null });
  });

  it("tocar de novo DESMARCA (erro na separação) e a linha volta a pedir as 30", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(linha(/Preto · M/));
    fireEvent.click(linha(/Preto · M/));
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText(/conferidas na mão/)).toBeNull();
    // dois toques seguidos: vai só o estado final (nenhuma na mão)
    await waitFor(() => expect(chamadas.length).toBe(1));
    expect(chamadas[0].corpo).toMatchObject({ variantId: "va", quantidade: 0 });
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
    fireEvent.click(screen.getAllByRole("button", { name: "não tem no estoque" })[0]);
    fireEvent.change(screen.getByLabelText("Quantas não tem no estoque"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "sai sem ela" }));
    fireEvent.click(linha(/Preto · M/));
    expect(screen.getAllByText(/26 conferidas na mão/).length).toBeGreaterThan(0);
    await waitFor(() => expect(chamadas.length).toBe(2));
    expect(chamadas.map((c) => c.url.split("/").pop())).toEqual(["falta", "na-mao"]);
    expect(chamadas[0].corpo).toMatchObject({ variantId: "va", falta: 4 });
  });

  it("linha fechada pelo LEITOR não vira botão: o clique não desfaz bipe", () => {
    const comBipe = { ...inicial, itens: [{ ...inicial.itens[1], bipada: 2 }, inicial.itens[0]] };
    render(<SepararView inicial={comBipe} meuId="eu" />);
    expect(linhas(/Branco · G/)).toEqual([]);
    expect(linha(/Preto · M/)).toBeTruthy();
    // e o + dela fica apagado: não há o que marcar numa linha que o leitor fechou
    expect((screen.getByRole("button", { name: /Uma a mais conferida na mão: Regata Alça Branco · G/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("SÓ PARTE da linha: o + marca de uma em uma, o − tira, e a linha continua aberta (preciso de 30, tenho 2)", async () => {
    render(<SepararView inicial={inicial} meuId="eu" />);
    const mais = () => screen.getByRole("button", { name: /Uma a mais conferida na mão: Regata Alça Preto · M/ });
    const menos = () => screen.getByRole("button", { name: /Uma a menos conferida na mão: Regata Alça Preto · M/ });
    expect((menos() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(mais());
    fireEvent.click(mais());
    fireEvent.click(mais());
    fireEvent.click(menos());
    expect(screen.getAllByText(/2 conferidas na mão/).length).toBeGreaterThan(0);
    // a linha segue ABERTA: não conclui com 28 por resolver
    expect((screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement).disabled).toBe(true);
    // o número é ABSOLUTO: quatro toques seguidos são UMA ida, com o último (2)
    await waitFor(() => expect(chamadas.length).toBe(1));
    expect(chamadas[0].url).toBe("/api/etiquetas/separacao/p1/na-mao");
    expect(chamadas[0].corpo).toEqual({ variantId: "va", quantidade: 2, carimbo: null });
    // o toque na linha marcada em parte FECHA o resto (não desmarca)
    fireEvent.click(linha(/Preto · M/));
    expect(screen.getAllByText(/30 conferidas na mão/).length).toBeGreaterThan(0);
  });

  it("o + que o servidor recusa volta para o que ele confirmou, não para zero", async () => {
    let n = 0;
    responder = () =>
      ++n === 1
        ? new Response(JSON.stringify({ ok: true, item: { variantId: "va", naMao: 1 } }), { status: 200 })
        : new Response(JSON.stringify({ error: "Este pedido não está mais na fila." }), { status: 409 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    const mais = () => screen.getByRole("button", { name: /Uma a mais conferida na mão: Regata Alça Preto · M/ });
    fireEvent.click(mais());
    await waitFor(() => expect(chamadas.length).toBe(1));
    fireEvent.click(mais());
    await waitFor(() => expect(screen.getByText(/não está mais na fila/)).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText(/1 conferida na mão/).length).toBeGreaterThan(0));
    expect(screen.queryByText(/2 conferidas na mão/)).toBeNull();
  });
  it("o servidor GRAVOU outro número (outra tela bipou a mesma peça): a tela relê a contagem de lá, não fica presa", async () => {
    // lá a linha já tinha 25 bipadas: das 30 pedidas pela tela, o servidor grava 5
    const doServidor = { ...inicial, itens: [{ ...inicial.itens[0], bipada: 25, naMao: 5 }, inicial.itens[1]] };
    responder = (url) =>
      url.endsWith("/na-mao")
        ? new Response(JSON.stringify({ ok: true, item: doServidor.itens[0] }), { status: 200 })
        : new Response(JSON.stringify(doServidor), { status: 200 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(linha(/Preto · M/));
    await waitFor(() => expect(chamadas.map((c) => c.url.split("/").pop())).toEqual(["na-mao", "p1"]));
    await waitFor(() => expect(screen.getByText(/outra tela/)).toBeTruthy());
    // 25 bipadas + 5 na mão = 30: a linha está FECHADA aqui também
    expect(linha(/Preto · M/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByText(/5 conferidas na mão/).length).toBeGreaterThan(0);
  });
});

// RN-116 — a linha da peça
describe("RN-116: a peça que não tem no estoque vai para a produção e o pedido espera", () => {
  it("'vai para produção' marca a linha, manda ao servidor e NÃO libera o concluir", async () => {
    responder = (url) =>
      url.endsWith("/producao")
        ? new Response(JSON.stringify({ ok: true, item: { producao: 4 } }), { status: 200 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(screen.getAllByRole("button", { name: "não tem no estoque" })[0]);
    fireEvent.change(screen.getByLabelText("Quantas não tem no estoque"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "vai para produção" }));
    expect(screen.getAllByText(/· 4 na produção/).length).toBeGreaterThan(0);
    await waitFor(() => expect(chamadas.length).toBe(1));
    expect(chamadas[0].url.endsWith("/producao")).toBe(true);
    expect(chamadas[0].corpo).toMatchObject({ variantId: "va", quantidade: 4, carimbo: null });
    // o resto conferido: só falta a produção — e o pedido NÃO conclui
    fireEvent.click(linha(/Branco · G/));
    // o toque na linha fecha só as 26 SEM destino: as 4 da produção ficam lá
    fireEvent.click(linha(/Preto · M/));
    expect(screen.getAllByText(/26 conferidas na mão/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/· 4 na produção/).length).toBeGreaterThan(0);
    await waitFor(() => expect(chamadas.some((c) => c.url.endsWith("/na-mao") && c.corpo.variantId === "va" && c.corpo.quantidade === 26 && !("marcar" in c.corpo))).toBe(true));
    expect((screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "mudar produção" })).toBeTruthy();
  });

  it("só falta a produção: a tela diz que o pedido fica guardado, e tocar na peça quando ela chega libera o concluir", async () => {
    const esperando = {
      ...inicial,
      itens: [
        { ...inicial.itens[0], naMao: 26, producao: 4 },
        { ...inicial.itens[1], bipada: 2 },
      ],
    };
    render(<SepararView inicial={esperando} meuId="eu" />);
    expect(screen.getByText(/Esperando 4 peças da produção/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement).disabled).toBe(true);
    // o toque que consome a produção PERGUNTA antes: "não" deixa tudo como está
    const confirmar = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmar);
    fireEvent.click(linha(/Preto · M/));
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/· 4 na produção/).length).toBeGreaterThan(0);
    confirmar.mockReturnValue(true);
    fireEvent.click(linha(/Preto · M/)); // chegou: fecha a linha
    expect(screen.queryByText(/na produção/)).toBeNull();
    expect((screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("o servidor recusou: a tela DIZ e relê a contagem dele (a peça não fica na produção só aqui)", async () => {
    responder = (url) =>
      url.endsWith("/producao")
        ? new Response(JSON.stringify({ error: "Este pedido não está mais na fila.", motivo: null }), { status: 409 })
        : new Response(JSON.stringify({ ...inicial }), { status: 200 });
    render(<SepararView inicial={inicial} meuId="eu" />);
    fireEvent.click(screen.getAllByRole("button", { name: "não tem no estoque" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "vai para produção" }));
    expect(screen.getAllByText(/· 30 na produção/).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByText(/não está mais na fila/)).toBeTruthy());
    await waitFor(() => expect(screen.queryByText(/na produção/)).toBeNull());
  });

  it("'Mandar para a produção as N que faltam' manda TODAS as linhas abertas de uma vez, só o que está sem destino, e pergunta antes", async () => {
    // o servidor confirma a quantidade que recebeu
    responder = () => {
      const ultima = chamadas[chamadas.length - 1];
      return new Response(JSON.stringify({ ok: true, item: { producao: ultima.corpo.quantidade } }), { status: 200 });
    };
    const confirmar = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmar);
    const parte = { ...inicial, itens: [{ ...inicial.itens[0], naMao: 10 }, inicial.itens[1]] };
    render(<SepararView inicial={parte} meuId="eu" />);
    const botao = screen.getByRole("button", { name: /Mandar para a produção as 22 que faltam/ });
    fireEvent.click(botao); // "não": nada muda
    expect(chamadas.length).toBe(0);
    confirmar.mockReturnValue(true);
    fireEvent.click(botao);
    await waitFor(() => expect(chamadas.length).toBe(2));
    expect(chamadas.map((c) => [c.url.endsWith("/producao"), c.corpo.variantId, c.corpo.quantidade])).toEqual([
      [true, "va", 20], // 30 pedidas − 10 conferidas na mão
      [true, "vb", 2],
    ]);
    expect(screen.getByText(/Esperando 22 peças da produção/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Mandar para a produção as/ })).toBeNull();
    expect((screen.getByRole("button", { name: /Concluir separação/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
