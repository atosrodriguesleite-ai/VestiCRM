// Guarda RN-118
import { describe, it, expect } from "vitest";
import {
  conciliarPrecosDeLa,
  mesmoPreco,
  precoDaMaioria,
  precoDoTamanho,
  precosParaEnviar,
  type VariacaoParaConciliar,
} from "../preco-por-tamanho";

/**
 * RN-118 · PREÇO PRÓPRIO POR TAMANHO. O caso que criou a regra (Entre Linhas,
 * 16/12/2026): o "Top Kesia" custa R$ 79,90 no Único e R$ 89,90 no Plus na
 * Nuvemshop. A sincronização gravava os dois no MODELO, um por cima do outro,
 * e o envio de preço mandava um número só para as duas variações.
 */
const aplicar = (modelo: number, variacoes: VariacaoParaConciliar[]) => {
  const plano = conciliarPrecosDeLa(modelo, variacoes);
  const proprios = new Map(variacoes.map((v) => [v.id, v.proprio]));
  for (const m of plano.proprios) proprios.set(m.id, m.proprio);
  return { modelo: plano.modelo ?? modelo, proprios: Object.fromEntries(proprios), mudou: plano.modelo !== null || plano.proprios.length > 0 };
};

describe("precoDoTamanho: o próprio vale, senão o do modelo", () => {
  it("sem preço próprio segue o modelo", () => {
    expect(precoDoTamanho(79.9, null)).toBe(79.9);
    expect(precoDoTamanho(79.9, undefined)).toBe(79.9);
  });
  it("com preço próprio, vale o próprio", () => {
    expect(precoDoTamanho(79.9, 89.9)).toBe(89.9);
  });
  it("zero, negativo e número torto NÃO são preço próprio (o tamanho não sai de graça)", () => {
    expect(precoDoTamanho(79.9, 0)).toBe(79.9);
    expect(precoDoTamanho(79.9, -5)).toBe(79.9);
    expect(precoDoTamanho(79.9, NaN)).toBe(79.9);
  });
  it("meio centavo não é diferença", () => {
    expect(mesmoPreco(79.9, 79.904)).toBe(true);
    expect(mesmoPreco(79.9, 79.91)).toBe(false);
  });
});

describe("precoDaMaioria: o modelo é o preço da maioria; no empate, o que ele já tem — senão o menor", () => {
  it("maioria", () => expect(precoDaMaioria([10, 10, 10, 12])).toBe(10));
  it("maioria cara, um tamanho em promoção", () => expect(precoDaMaioria([8, 10, 10, 10])).toBe(10));
  it("empate sem preferido fica com o menor, em qualquer ordem", () => {
    expect(precoDaMaioria([79.9, 89.9])).toBe(79.9);
    expect(precoDaMaioria([89.9, 79.9])).toBe(79.9);
  });
  it("empate: o preço que o modelo JÁ TEM fica (trocar desfaria o número digitado na ficha)", () => {
    expect(precoDaMaioria([79.9, 89.9], 89.9)).toBe(89.9);
    expect(precoDaMaioria([95, 89.9], 95)).toBe(95);
    // preferido que não está entre os empatados não inventa preço
    expect(precoDaMaioria([79.9, 89.9], 50)).toBe(79.9);
    // e nunca vence a maioria
    expect(precoDaMaioria([10, 10, 12], 12)).toBe(10);
  });
  it("zero e número torto não votam; sem preço nenhum não decide", () => {
    expect(precoDaMaioria([0, 0, 12])).toBe(12);
    expect(precoDaMaioria([0, NaN])).toBeNull();
    expect(precoDaMaioria([])).toBeNull();
  });
});

describe("conciliarPrecosDeLa: o varejo da Nuvemshop entra variação a variação", () => {
  const top = (vistoUnico?: number, vistoPlus?: number, proprioPlus: number | null = null): VariacaoParaConciliar[] => [
    { id: "unico", proprio: null, vinculada: true, visto: vistoUnico },
    { id: "plus", proprio: proprioPlus, vinculada: true, visto: vistoPlus },
  ];

  it("o caso da Entre Linhas: cada tamanho com o preço dele, e o modelo NÃO troca de lado", () => {
    // o modelo já estava num dos dois preços (o da última variação lida): fica
    expect(aplicar(79.9, top(79.9, 89.9))).toMatchObject({ modelo: 79.9, proprios: { unico: null, plus: 89.9 } });
    expect(aplicar(89.9, top(79.9, 89.9))).toMatchObject({ modelo: 89.9, proprios: { unico: 79.9, plus: null } });
    // modelo com um preço que nenhum tamanho tem: vale o menor
    expect(aplicar(50, top(79.9, 89.9))).toMatchObject({ modelo: 79.9, proprios: { unico: null, plus: 89.9 } });
  });

  it("a lojista mudou o varejo do modelo aqui (95): a rodada seguinte NÃO vira o modelo para o outro tamanho", () => {
    // depois do envio, lá está Único 95 e Plus 89,90
    const plano = conciliarPrecosDeLa(95, top(95, 89.9, 89.9));
    expect(plano).toEqual({ modelo: null, proprios: [] });
  });

  it("vínculo ÓRFÃO (passado como não vinculada) não vota com o preço velho nem é mexido", () => {
    // duas vivas subiram para 12 lá; três órfãs guardam 10
    const r = aplicar(10, [
      { id: "viva-1", proprio: null, vinculada: true, visto: 12 },
      { id: "viva-2", proprio: null, vinculada: true, visto: 12 },
      { id: "orfa-1", proprio: null, vinculada: false },
      { id: "orfa-2", proprio: null, vinculada: false },
      { id: "orfa-3", proprio: 10, vinculada: false },
    ]);
    expect(r.modelo).toBe(12);
    expect(r.proprios).toEqual({ "viva-1": null, "viva-2": null, "orfa-1": null, "orfa-2": null, "orfa-3": 10 });
  });

  it("a rodada seguinte não muda NADA (era o preço trocando a cada sincronização)", () => {
    const plano = conciliarPrecosDeLa(79.9, top(79.9, 89.9, 89.9));
    expect(plano).toEqual({ modelo: null, proprios: [] });
  });

  it("a loja subiu o preço da peça inteira lá: o modelo acompanha e ninguém ganha preço próprio", () => {
    const r = aplicar(79.9, top(84.9, 84.9));
    expect(r.modelo).toBe(84.9);
    expect(r.proprios).toEqual({ unico: null, plus: null });
  });

  it("a loja igualou os tamanhos lá: o preço próprio some", () => {
    const r = aplicar(79.9, top(79.9, 79.9, 89.9));
    expect(r.modelo).toBe(79.9);
    expect(r.proprios).toEqual({ unico: null, plus: null });
  });

  it("produto daqui que junta dois de lá: a variação que não veio nesta rodada vale pelo que está guardado", () => {
    // só o Plus veio agora, mais caro; o Único (de outro produto de lá) segue 79,90
    const r = aplicar(79.9, [
      { id: "unico", proprio: null, vinculada: true },
      { id: "plus", proprio: null, vinculada: true, visto: 89.9 },
    ]);
    expect(r.modelo).toBe(79.9);
    expect(r.proprios).toEqual({ unico: null, plus: 89.9 });
  });

  it("quando o modelo muda, a vinculada que não veio GUARDA o preço que tinha", () => {
    // três tamanhos subiram para 12 lá; o quarto (não veio) continua 10
    const r = aplicar(10, [
      { id: "p", proprio: null, vinculada: true, visto: 12 },
      { id: "m", proprio: null, vinculada: true, visto: 12 },
      { id: "g", proprio: null, vinculada: true, visto: 12 },
      { id: "gg", proprio: null, vinculada: true },
    ]);
    expect(r.modelo).toBe(12);
    expect(r.proprios).toEqual({ p: null, m: null, g: null, gg: 10 });
  });

  it("variação SEM vínculo não é tocada: o preço próprio dela é da loja", () => {
    const r = aplicar(79.9, [
      { id: "unico", proprio: null, vinculada: true, visto: 79.9 },
      { id: "plus", proprio: null, vinculada: true, visto: 89.9 },
      { id: "so-daqui", proprio: 99, vinculada: false },
      { id: "so-daqui-2", proprio: null, vinculada: false },
    ]);
    expect(r.proprios).toMatchObject({ "so-daqui": 99, "so-daqui-2": null });
  });

  it("preço zero vindo de lá não vira preço nem apaga o que existe", () => {
    const plano = conciliarPrecosDeLa(79.9, top(0, 0, 89.9));
    expect(plano).toEqual({ modelo: null, proprios: [] });
  });

  it("sem variação vinculada nem preço visto, nada a fazer", () => {
    expect(conciliarPrecosDeLa(79.9, [{ id: "a", proprio: null, vinculada: false }])).toEqual({ modelo: null, proprios: [] });
  });
});

describe("precosParaEnviar: cada variação vinculada vai com o preço DELA", () => {
  const produto = {
    retailPrice: 79.9,
    nuvemshopId: "np-1",
    variants: [
      { id: "unico", retailPrice: null, nuvemshopId: "ns-u", nuvemshopProductId: null },
      { id: "plus", retailPrice: 89.9, nuvemshopId: "ns-p", nuvemshopProductId: "np-2" },
      { id: "so-daqui", retailPrice: 50, nuvemshopId: null, nuvemshopProductId: null },
    ],
  };

  it("o Plus NÃO é achatado no preço do modelo", () => {
    expect(precosParaEnviar(produto)).toEqual([
      { variantId: "unico", nsProductId: "np-1", nsVariantId: "ns-u", preco: 79.9 },
      { variantId: "plus", nsProductId: "np-2", nsVariantId: "ns-p", preco: 89.9 },
    ]);
  });

  it("variação sem vínculo, ou sem produto de lá conhecido, não vai", () => {
    expect(precosParaEnviar({ ...produto, nuvemshopId: null }).map((e) => e.variantId)).toEqual(["plus"]);
  });
});
