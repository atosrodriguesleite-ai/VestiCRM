// @vitest-environment jsdom
// Guarda RN-115
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { SeparacaoView, type LinhaDaFila } from "@/app/(app)/separacao/separacao-view";

/**
 * A TELA DE SEPARAÇÃO (RN-115): os cartões do topo são o resumo E o filtro,
 * e o número de cada cartão é a quantidade de pedidos que a lista dele abre.
 */
// quinta, 10/12/2026, 12h em São Paulo
const AGORA = "2026-12-10T15:00:00.000Z";

// a tela acerta o relógio pelo aparelho ao montar: o teste prende o dia
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(AGORA));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
    ...x,
  };
}

const A_SEPARAR = [
  linha({ id: "1", emAndamento: { quem: "Bia", desde: AGORA, minha: false } }),
  linha({ id: "2", pagoEm: "2026-12-07T15:00:00.000Z" }), // 3 dias úteis: parado
  linha({ id: "3", previsaoEnvio: "2026-12-10" }), // sai hoje
];
const SEPARADOS = [
  linha({ id: "4", separadoEm: "2026-12-09T15:00:00.000Z", status: "Separação" }),
  linha({ id: "5", separadoEm: "2026-12-08T15:00:00.000Z", naLoja: false, saiu: true, status: "Enviado" }),
  // separado e depois cancelado: não é "enviado" e não está na loja
  linha({ id: "6", separadoEm: "2026-12-08T15:00:00.000Z", naLoja: false, saiu: false, status: "Cancelado" }),
  // a corrida das duas consultas: o mesmo pedido veio também em "a separar"
  linha({ id: "3", previsaoEnvio: "2026-12-10", separadoEm: "2026-12-10T14:00:00.000Z", status: "Separação" }),
];

function tela(aSeparar = A_SEPARAR, separados = SEPARADOS) {
  return render(<SeparacaoView aSeparar={aSeparar} separados={separados} cortada={false} agora={AGORA} atalhoDeCompra={false} />);
}
const cartao = (nome: RegExp) => screen.getByRole("tab", { name: nome });
const numeroDo = (nome: RegExp) => Number(cartao(nome).querySelector(".tabular-nums")!.textContent);
const pedidosNaLista = () => screen.queryAllByRole("listitem").map((li) => within(li).getByText(/^#\d+$/).textContent);

describe("os cartões são o resumo e o filtro", () => {
  it("cada cartão abre uma lista com exatamente o número que ele mostra", () => {
    tela();
    for (const nome of [/A separar/, /Aguardando envio/, /Saem hoje/, /Parados/, /Enviados/]) {
      fireEvent.click(cartao(nome));
      expect(cartao(nome).getAttribute("aria-selected")).toBe("true");
      expect(pedidosNaLista().length).toBe(numeroDo(nome));
    }
  });

  it("o pedido que veio nas duas listas aparece UMA vez, como separado", () => {
    tela();
    expect(pedidosNaLista()).toEqual(["#1", "#2"]); // o #3 já foi separado
    fireEvent.click(cartao(/Aguardando envio/));
    expect(pedidosNaLista().sort()).toEqual(["#3", "#4"]);
  });

  it("\"Enviados\" é só o que saiu de verdade — o cancelado depois de separado fica fora", () => {
    tela();
    fireEvent.click(cartao(/Enviados/));
    expect(pedidosNaLista()).toEqual(["#5"]);
  });

  it("a busca filtra dentro do cartão escolhido", () => {
    tela();
    fireEvent.change(screen.getByLabelText("Buscar"), { target: { value: "Cliente 2" } });
    expect(pedidosNaLista()).toEqual(["#2"]);
  });
});

describe("\"Separar o próximo\"", () => {
  const proximo = () => screen.getByText(/Separar o próximo/).closest("a")!.getAttribute("href");

  it("pula o pedido que uma colega está separando", () => {
    tela();
    expect(proximo()).toBe("/separacao/2");
  });

  it("não pula o que eu mesma comecei", () => {
    tela([linha({ id: "1", emAndamento: { quem: "Eu", desde: AGORA, minha: true } }), linha({ id: "2" })], []);
    expect(proximo()).toBe("/separacao/1");
  });

  it("se todos estão com colegas, ainda aponta o mais antigo", () => {
    tela([linha({ id: "1", emAndamento: { quem: "Bia", desde: AGORA, minha: false } })], []);
    expect(proximo()).toBe("/separacao/1");
  });
});
