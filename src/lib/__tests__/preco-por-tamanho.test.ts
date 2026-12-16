// Guarda RN-118
import { describe, it, expect } from "vitest";
import {
  conciliarPrecosDeLa,
  mesmoPreco,
  precoDaMaioria,
  precoDoTamanho,
  precoDoCard,
  precoNoCard,
  precosDoTamanho,
  precosParaEnviar,
  valorDaLinha,
  type VariacaoParaConciliar,
} from "../preco-por-tamanho";
import { precosDoTamanhoNaVitrine } from "../catalogo/preco-na-vitrine";
import { cardsDaPeca } from "../catalogo/secoes";
import { catalogPrice } from "../orders";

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

/* ---- ETAPA 2: o catálogo mostra e cobra por tamanho ---------------------- */

describe("precosDoTamanho: varejo e atacado, cada um pela régua do tamanho", () => {
  const modelo = { retailPrice: 79.9, wholesalePrice: 50 };

  it("sem preço próprio, os dois são os do modelo", () => {
    expect(precosDoTamanho(modelo, { retailPrice: null, wholesalePrice: null })).toEqual(modelo);
    expect(precosDoTamanho(modelo, null)).toEqual(modelo);
  });

  it("próprio só no varejo: o atacado segue o modelo (e vice-versa)", () => {
    expect(precosDoTamanho(modelo, { retailPrice: 89.9 })).toEqual({ retailPrice: 89.9, wholesalePrice: 50 });
    expect(precosDoTamanho(modelo, { wholesalePrice: 60 })).toEqual({ retailPrice: 79.9, wholesalePrice: 60 });
  });

  it("zero nunca é preço próprio — o tamanho não sai de graça", () => {
    expect(precosDoTamanho(modelo, { retailPrice: 0, wholesalePrice: 0 })).toEqual(modelo);
  });

  it("a escolha varejo × atacado é a de sempre, olhando o preço DO TAMANHO", () => {
    const plus = precosDoTamanho(modelo, { retailPrice: 89.9, wholesalePrice: 60 });
    expect(catalogPrice(plus, "VAREJO")).toBe(89.9);
    expect(catalogPrice(plus, "ATACADO")).toBe(60);
    // modelo sem atacado e tamanho sem atacado próprio: cai no varejo DO TAMANHO
    expect(catalogPrice(precosDoTamanho({ retailPrice: 79.9, wholesalePrice: 0 }, { retailPrice: 89.9 }), "ATACADO")).toBe(89.9);
  });
});

describe("precosDoTamanhoNaVitrine: só viaja o que difere do modelo", () => {
  const modelo = { retailPrice: 79.9, wholesalePrice: 50 };
  const cheio = { modo: "VAREJO", comDesconto: (v: number) => v, temDesconto: false };

  it("loja sem preço por tamanho não ganha campo nenhum", () => {
    expect(precosDoTamanhoNaVitrine(modelo, { retailPrice: null, wholesalePrice: null }, cheio)).toEqual({});
    // próprio IGUAL ao do modelo também não viaja
    expect(precosDoTamanhoNaVitrine(modelo, { retailPrice: 79.9 }, cheio)).toEqual({});
  });

  it("o Plus viaja com o preço dele", () => {
    expect(precosDoTamanhoNaVitrine(modelo, { retailPrice: 89.9 }, cheio)).toEqual({ preco: 89.9 });
  });

  it("no modo ATACADO o varejo próprio não muda o preço da visita", () => {
    expect(precosDoTamanhoNaVitrine(modelo, { retailPrice: 89.9 }, { ...cheio, modo: "ATACADO" })).toEqual({});
    expect(
      precosDoTamanhoNaVitrine(modelo, { wholesalePrice: 60 }, { ...cheio, modo: "ATACADO" })
    ).toEqual({ preco: 60, atacado: 60 });
  });

  it("com desconto: o preço vai descontado e o cheio vai junto, para riscar", () => {
    const dezPorCento = (v: number) => Math.round(v * 0.9 * 100) / 100;
    expect(
      precosDoTamanhoNaVitrine(modelo, { retailPrice: 89.9 }, { modo: "VAREJO", comDesconto: dezPorCento, temDesconto: true })
    ).toEqual({ preco: 80.91, precoCheio: 89.9 });
  });
});

describe("o card: quanto custa cada tamanho, quanto vale a linha e o que ele anuncia", () => {
  const unico = { size: "Único", available: true };
  const plus = { size: "Plus", available: true, preco: 89.9, precoCheio: 99.9 };

  it("precoNoCard: o próprio quando veio, senão o do modelo; tamanho desconhecido vale o modelo", () => {
    expect(precoNoCard(79.9, [unico, plus], "Único")).toBe(79.9);
    expect(precoNoCard(79.9, [unico, plus], "Plus")).toBe(89.9);
    expect(precoNoCard(79.9, [unico, plus], "GG")).toBe(79.9);
  });

  it("valorDaLinha: cada tamanho pelo preço dele, sem centavo fantasma", () => {
    expect(valorDaLinha(79.9, [unico, plus], { Único: 1, Plus: 2 })).toBe(259.7);
    expect(valorDaLinha(19.9, [{ size: "P", available: true }], { P: 3 })).toBe(59.7);
    expect(valorDaLinha(79.9, [unico, plus], { Único: 0 })).toBe(0);
  });

  it("preço único: o card diz o número, sem 'a partir de'", () => {
    expect(precoDoCard(79.9, [unico, { size: "G", available: true }], 88)).toEqual({ preco: 79.9, cheio: 88, varia: false });
  });

  it("preços diferentes: 'a partir de' o MENOR", () => {
    expect(precoDoCard(79.9, [unico, plus], 88)).toEqual({ preco: 79.9, cheio: 88, varia: true });
  });

  it("só o Plus disponível: anuncia o preço do Plus, não um que não dá para comprar", () => {
    const r = precoDoCard(79.9, [{ ...unico, available: false }, plus], 88);
    expect(r).toEqual({ preco: 89.9, cheio: 99.9, varia: false });
  });

  it("nada disponível: olha todos", () => {
    const r = precoDoCard(79.9, [{ ...unico, available: false }, { ...plus, available: false }]);
    expect(r).toMatchObject({ preco: 79.9, varia: true });
  });

  it("cardsDaPeca leva o preço do tamanho até o card — e não inventa campo onde não há", () => {
    const [card] = cardsDaPeca(
      {
        id: "p1",
        category: "Tops",
        variants: [
          { color: "Preto", size: "Único", disponivel: 3 },
          { color: "Preto", size: "Plus", disponivel: 2, preco: 89.9 },
        ],
      },
      false
    );
    expect(card.sizes.find((t) => t.size === "Plus")).toMatchObject({ preco: 89.9 });
    expect(Object.keys(card.sizes.find((t) => t.size === "Único")!)).toEqual(["size", "available", "disponivel"]);
  });
});
