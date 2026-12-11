// @vitest-environment jsdom
// Guarda RN-117
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { ModoTvDaProducao } from "@/app/(app)/separacao/modo-tv-producao";
import { SeparacaoView, type LinhaDaFila } from "@/app/(app)/separacao/separacao-view";

/**
 * A TV DA PRODUÇÃO E O BOTÃO "PRONTA" (RN-117), com a tela de verdade em
 * jsdom: a TV pede sozinha, mantém a última lista quando falha e diz o que
 * foi; "Pronta" na lista muda a tela na hora e manda ao servidor.
 */
const AGORA = "2026-12-10T15:00:00.000Z";
const peca = (chave: string, x: object = {}) => ({
  chave,
  modelo: "Regata Quadrada",
  cor: "Azul Marinho",
  tamanho: "P",
  quantidade: 3,
  pedidos: [{ numero: "#0490", cliente: "Maria Aparecida da Silva", quantidade: 3 }],
  dias: 3,
  nivel: "alerta",
  sai: null,
  desde: null,
  hex: "#1b2a4a",
  ...x,
});
type PecaDeTeste = ReturnType<typeof peca>;
/** a fila que a tela desenha: um bloco por pedido, com as peças dele (como a rota monta) */
const filaDe = (pecas: PecaDeTeste[]) => {
  const blocos = new Map<string, { id: string; numero: string; cliente: string; pecas: number; dias: number | null; nivel: string; sai: string | null; desde: string | null; linhas: object[] }>();
  for (const p of pecas)
    for (const o of p.pedidos) {
      const b = blocos.get(o.numero) ?? { id: o.numero, numero: o.numero, cliente: o.cliente, pecas: 0, dias: p.dias, nivel: p.nivel, sai: p.sai, desde: p.desde, linhas: [] };
      b.pecas += o.quantidade;
      b.linhas.push({ chave: `${p.chave}|${o.numero}`, variantId: p.chave, modelo: p.modelo, cor: p.cor, tamanho: p.tamanho, quantidade: o.quantidade, desde: p.desde, hex: p.hex });
      blocos.set(o.numero, b);
    }
  return [...blocos.values()];
};
const resposta = (pecas: PecaDeTeste[], placar: object = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ loja: "Toque Leve", agora: AGORA, placar: { pecas: 3, modelos: 1, pedidos: 1, urgentes: 3, prontas: 0, maisAntigo: 3, ...placar }, pecas, fila: filaDe(pecas) }),
});

let buscar: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(AGORA));
  buscar = vi.fn();
  vi.stubGlobal("fetch", buscar);
  refresh.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const assentar = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("o Modo TV da produção", () => {
  it("mostra a peça, a quantidade, o tamanho, o pedido COM o nome da cliente e a pressa — e nenhum travessão", async () => {
    buscar.mockResolvedValue(resposta([peca("v1")]));
    render(<ModoTvDaProducao aoFechar={() => {}} />);
    await assentar();
    expect(buscar).toHaveBeenCalledWith("/api/etiquetas/separacao/producao-tv", { cache: "no-store" });
    expect(screen.getByText("Regata Quadrada")).toBeTruthy();
    expect(screen.getByText("Azul Marinho")).toBeTruthy();
    expect(screen.getByLabelText("tamanho P")).toBeTruthy();
    expect(screen.getByText(/#0490/)).toBeTruthy();
    expect(screen.getByText("Maria Aparecida")).toBeTruthy();
    expect(screen.getByLabelText("3 peças")).toBeTruthy();
    // pedido do dono: sem travessão entre as palavras, em lugar nenhum da tela
    expect(document.body.textContent).not.toMatch(/[—–]/);
    expect(screen.getByText("3 DIAS ESPERANDO")).toBeTruthy();
    expect(screen.getByText(/Entregue na expedição/)).toBeTruthy();
  });

  it("a fila é POR PEDIDO: um cabeçalho com o número e a cliente, e as peças dele juntas embaixo; a mesma peça em dois pedidos são duas linhas", async () => {
    buscar.mockResolvedValue(
      resposta([
        peca("v1", { quantidade: 5, pedidos: [{ numero: "#0490", cliente: "Maria Aparecida da Silva", quantidade: 3 }, { numero: "#0493", cliente: "Loja Bela", quantidade: 2 }] }),
        peca("v2", { modelo: "Regata Nadador", cor: "Preto", tamanho: "G" }),
      ])
    );
    render(<ModoTvDaProducao aoFechar={() => {}} />);
    await assentar();
    const itens = [...document.querySelectorAll("ol > li:not([aria-hidden])")].map((li) => li.textContent ?? "");
    expect(itens).toHaveLength(5);
    expect(itens[0]).toMatch(/^1Pedido #0490 · Maria Aparecida6 peças/);
    expect(itens[1]).toMatch(/3×Regata Quadrada/);
    expect(itens[2]).toMatch(/3×Regata Nadador/);
    expect(itens[3]).toMatch(/^2Pedido #0493 · Loja Bela2 peças/);
    expect(itens[4]).toMatch(/2×Regata Quadrada/);
  });

  it("pede de novo sozinha; quando CHEGA pedido cai o alerta com a moldura acesa, a linha acende como NOVO, e o alerta some sozinho", async () => {
    const nova = peca("v2", { modelo: "Regata Nadador", cor: "Preto", tamanho: "G", pedidos: [{ numero: "#0493", cliente: "Loja Bela", quantidade: 2 }] });
    buscar.mockResolvedValueOnce(resposta([peca("v1")])).mockResolvedValue(resposta([peca("v1"), nova]));
    render(<ModoTvDaProducao aoFechar={() => {}} />);
    await assentar();
    // a primeira leitura não é chegada: a TV acabou de ligar
    expect(screen.queryByText("NOVO")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(buscar).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Regata Nadador")).toBeTruthy();
    expect(screen.getAllByText("NOVO")).toHaveLength(1);
    const alerta = screen.getByRole("status");
    expect(alerta.textContent).toMatch(/Chegou pedido na produção/);
    expect(alerta.textContent).toMatch(/#0493 · Loja Bela · 2 peças: Regata Nadador · Preto · G/);
    expect(document.querySelector(".ptv-moldura")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[—–]/);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.querySelector(".ptv-moldura")).toBeNull();
    // a linha segue marcada como NOVO por mais um tempo
    expect(screen.getAllByText("NOVO")).toHaveLength(1);
  });

  it("o painel 'Para ganhar tempo' diz o que dá para costurar em sequência", async () => {
    buscar.mockResolvedValue(
      resposta([peca("v1"), peca("v2", { tamanho: "M" }), peca("v3", { modelo: "Regata Alça", tamanho: "G" })])
    );
    render(<ModoTvDaProducao aoFechar={() => {}} />);
    await assentar();
    expect(screen.getByText("Para ganhar tempo")).toBeTruthy();
    expect(screen.getByText("6 peças de Regata Quadrada em Azul Marinho")).toBeTruthy();
    expect(screen.getByText("9 peças em Azul Marinho")).toBeTruthy();
    expect(screen.getByText("melhor sequência")).toBeTruthy();
  });

  it("se o pedido falha, mantém a última lista e diz o que foi", async () => {
    buscar.mockResolvedValueOnce(resposta([peca("v1")])).mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    render(<ModoTvDaProducao aoFechar={() => {}} />);
    await assentar();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByText(/sessão venceu/)).toBeTruthy();
    expect(screen.getByText("Regata Quadrada")).toBeTruthy();
  });

  it("sem nada para fazer diz 'Tudo em dia'; Esc fecha", async () => {
    buscar.mockResolvedValue(resposta([], { pecas: 0, urgentes: 0 }));
    const aoFechar = vi.fn();
    render(<ModoTvDaProducao aoFechar={aoFechar} />);
    await assentar();
    expect(screen.getByText("Tudo em dia")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(aoFechar).toHaveBeenCalled();
  });
});

describe("\"Pronta\" na lista do que produzir", () => {
  function linha(x: Partial<LinhaDaFila> & { id: string }): LinhaDaFila {
    return {
      numero: `#${x.id}`,
      cliente: `Cliente ${x.id}`,
      vendedora: null,
      pecas: 3,
      status: "Pago",
      pagoEm: "2026-12-10T12:00:00.000Z",
      emAndamento: null,
      separadoEm: null,
      destino: null,
      frete: { valor: 0, gratis: false },
      previsaoEnvio: null,
      transportadora: null,
      etiqueta: null,
      papeis: null,
      naLoja: true,
      saiu: false,
      producao: null,
      ...x,
    };
  }
  const p = (quantidade: number, pronta = 0) => ({ variantId: "v1", rotulo: "Regata Alça", detalhe: "Preto · M", quantidade, desde: null, pronta });
  const fila = [
    linha({ id: "1", producao: { pecas: [p(4)], total: 4, prontas: 0, nadaParaSeparar: true, soFaltaEla: true } }),
    linha({ id: "2", producao: { pecas: [p(3)], total: 3, prontas: 0, nadaParaSeparar: true, soFaltaEla: true } }),
  ];
  const tela = (aSeparar = fila) => render(<SeparacaoView aSeparar={aSeparar} separados={[]} cortada={false} agora={AGORA} atalhoDeCompra={false} />);
  const cartao = (nome: RegExp) => screen.getByRole("tab", { name: nome });
  const numeroDo = (nome: RegExp) => Number(cartao(nome).querySelector(".tabular-nums")!.textContent);

  it("marca pedido por pedido: a peça sai do 'a fazer', o pedido volta para 'A separar' e o servidor é avisado", async () => {
    buscar.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    tela();
    expect(numeroDo(/A separar/)).toBe(0);
    fireEvent.click(cartao(/Para produção/));
    expect(screen.getByText(/O que produzir: 7 peças/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Marcar como pronta: Regata Alça Preto · M do pedido #1/ }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(buscar).toHaveBeenCalledWith("/api/etiquetas/separacao/1/pronta", expect.objectContaining({ method: "POST", body: JSON.stringify({ variantId: "v1", pronta: true }) }));
    expect(screen.getByText(/O que produzir: 3 peças/)).toBeTruthy();
    expect(screen.getByText(/4 prontas, falta conferir/)).toBeTruthy();
    expect(screen.getByText("peça pronta — conferir")).toBeTruthy();
    expect(numeroDo(/A separar/)).toBe(1);
    expect(numeroDo(/Para produção/)).toBe(2);
    expect(refresh).toHaveBeenCalled();
    // o outro pedido continua esperando
    expect(screen.getByRole("button", { name: /Marcar como pronta: .* do pedido #2/ })).toBeTruthy();
  });

  it("se o servidor recusa, a marcação é desfeita e a frase aparece", async () => {
    buscar.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "Essa peça não está mais na produção deste pedido." }) });
    tela();
    fireEvent.click(cartao(/Para produção/));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Marcar como pronta: .* do pedido #1/ }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("alert").textContent).toMatch(/não está mais na produção/);
    expect(screen.getByText(/O que produzir: 7 peças/)).toBeTruthy();
    expect(numeroDo(/A separar/)).toBe(0);
  });

  it("a que já veio pronta do servidor mostra 'desfazer', que manda pronta: false", async () => {
    buscar.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    tela([linha({ id: "1", producao: { pecas: [p(4, 4)], total: 4, prontas: 4, nadaParaSeparar: true, soFaltaEla: false } })]);
    expect(numeroDo(/A separar/)).toBe(1);
    expect(screen.getByText(/Conferir a que chegou/)).toBeTruthy();
    fireEvent.click(cartao(/Para produção/));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Desfazer pronta/ }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(buscar).toHaveBeenCalledWith("/api/etiquetas/separacao/1/pronta", expect.objectContaining({ body: JSON.stringify({ variantId: "v1", pronta: false }) }));
    expect(numeroDo(/A separar/)).toBe(0);
  });

  it("pronta só em PARTE (3 de 5): diz quantas e mantém o botão para marcar o resto", () => {
    tela([linha({ id: "1", producao: { pecas: [p(5, 3)], total: 5, prontas: 3, nadaParaSeparar: true, soFaltaEla: false } })]);
    fireEvent.click(cartao(/Para produção/));
    expect(screen.getByText(/O que produzir: 2 peças/)).toBeTruthy();
    expect(screen.getByText("3 de 5 já prontas")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Marcar como pronta/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Desfazer pronta/ })).toBeNull();
  });

  it("com o pedido em voo, o segundo toque na MESMA linha não manda de novo", async () => {
    let soltar: (v: unknown) => void = () => {};
    buscar.mockReturnValue(new Promise((r) => { soltar = r; }));
    tela();
    fireEvent.click(cartao(/Para produção/));
    fireEvent.click(screen.getByRole("button", { name: /Marcar como pronta: .* do pedido #1/ }));
    // a linha já mostra "desfazer", mas travado enquanto o primeiro pedido não volta
    const desfazer = screen.getByRole("button", { name: /Desfazer pronta: .* do pedido #1/ }) as HTMLButtonElement;
    expect(desfazer.disabled).toBe(true);
    fireEvent.click(desfazer);
    expect(buscar).toHaveBeenCalledTimes(1);
    // e o outro pedido continua livre
    expect((screen.getByRole("button", { name: /Marcar como pronta: .* do pedido #2/ }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { soltar({ ok: true, status: 200, json: async () => ({ ok: true }) }); await vi.advanceTimersByTimeAsync(0); });
    expect((screen.getByRole("button", { name: /Desfazer pronta: .* do pedido #1/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("o botão 'Modo TV da produção' abre a TV, mesmo sem nada na lista", async () => {
    buscar.mockResolvedValue(resposta([], { pecas: 0, urgentes: 0 }));
    tela([]);
    fireEvent.click(cartao(/Para produção/));
    fireEvent.click(screen.getByRole("button", { name: /Modo TV da produção/ }));
    await assentar();
    expect(screen.getByRole("dialog", { name: "Modo TV da produção" })).toBeTruthy();
  });
});
