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

/* ---- ETAPA 3: as telas internas e a ficha -------------------------------- */

import {
  decidirPrecoProprio,
  mudouPrecoProprio,
  precoHerdadoDoTamanho,
  tamanhosDaFicha,
} from "../preco-por-tamanho";
import { faixaDoSugerido, precoSugeridoDoTamanho, unitPriceFor } from "../orders";
import {
  aplicarGradeNoPedido,
  chaveDaFaixa,
  modelosPorLinha,
  precoDaCelulaNova,
  precoDoCabecalho,
  resumoDaGrade,
} from "../pedido-grade";
import { cardsDoPedido } from "../revenda/precos";

describe("etapa 3 · o preço sugerido das telas internas olha o TAMANHO", () => {
  const top = {
    id: "top",
    name: "Top Kesia",
    retailPrice: 79.9,
    wholesalePrice: 50,
    variants: [
      { id: "u", color: "Preto", size: "Único 36/42", stock: 9, retailPrice: null, wholesalePrice: null },
      { id: "p", color: "Preto", size: "Plus 44/48", stock: 9, retailPrice: 89.9, wholesalePrice: 60 },
    ],
  };
  const sugerido = (id: string) => precoSugeridoDoTamanho(top, top.variants.find((v) => v.id === id));

  it("montando pedido (atacado por padrão): o Plus sugere o atacado DELE", () => {
    expect(sugerido("u")).toBe(50);
    expect(sugerido("p")).toBe(60);
    // pedido que veio do catálogo em varejo: o varejo de cada tamanho
    expect(precoSugeridoDoTamanho(top, top.variants[1], { source: "CATALOGO", catalogPriceMode: "VAREJO" })).toBe(89.9);
    // desconto de campanha gravado no pedido entra por cima (RN-040)
    expect(precoSugeridoDoTamanho(top, top.variants[1], { priceMode: "VAREJO", campaignDiscount: 10 })).toBe(80.91);
  });

  it("variação que a tela não conhece vale o preço do modelo", () => {
    expect(precoSugeridoDoTamanho(top, undefined)).toBe(50);
  });

  it("o cartão da busca diz 'a partir de' o menor quando os tamanhos divergem", () => {
    expect(faixaDoSugerido(top)).toEqual({ min: 50, varia: true });
    expect(faixaDoSugerido({ ...top, variants: [top.variants[0]] })).toEqual({ min: 50, varia: false });
    expect(faixaDoSugerido({ ...top, variants: [] })).toEqual({ min: 50, varia: false });
  });

  it("a grade cobra cada célula pelo preço do tamanho dela", () => {
    const q = new Map([["u", 1], ["p", 2]]);
    const preco = (_q: number, id?: string) => (id ? sugerido(id) : 50);
    expect(resumoDaGrade(q, preco)).toEqual({ pecas: 3, valor: 170, variacoes: 2 });
    expect(precoDoCabecalho(q, preco, ["u", "p"])).toEqual({ min: 50, max: 60 });
    // vazia: a FAIXA dos tamanhos, não só o preço do modelo
    expect(precoDoCabecalho(new Map(), preco, ["u", "p"])).toEqual({ min: 50, max: 60 });
    const linhas = aplicarGradeNoPedido([], top, top.variants, q, preco);
    expect(linhas.map((l) => [l.size, l.unitPrice])).toEqual([["Único 36/42", 50], ["Plus 44/48", 60]]);
  });

  it("a Central segue a escada do atacado com os preços do tamanho", () => {
    const precos = precosDoTamanho(top, top.variants[1]);
    // varejo até o mínimo, atacado a partir dele — os dois do PLUS
    expect(unitPriceFor({ ...precos, minQuantity: 6 }, 2, false)).toBe(89.9);
    expect(unitPriceFor({ ...precos, minQuantity: 6 }, 6, false)).toBe(60);
  });
});

describe("etapa 3 · a célula nova num pedido que já tem o modelo (editar itens e troca)", () => {
  const sugeridoDe = (id: string) => (id === "plus" || id === "plus2" ? 89.9 : 79.9);

  it("trocar o Único pelo Plus sugere o preço do PLUS — não o que o Único custou", () => {
    const linhas = [{ productId: "top", variantId: "unico", unitPrice: 79.9 }];
    expect(precoDaCelulaNova(linhas, "top", "plus", sugeridoDe)).toBe(89.9);
  });

  it("dentro da mesma faixa vale o COMBINADO com a cliente (a régua de sempre)", () => {
    // pagou R$ 70 pelo Único (desconto combinado): outro tamanho da mesma faixa entra a R$ 70
    const linhas = [{ productId: "top", variantId: "unico", unitPrice: 70 }];
    expect(precoDaCelulaNova(linhas, "top", "unico2", sugeridoDe)).toBe(70);
    // e o Plus, que é outra faixa, segue no preço dele
    expect(precoDaCelulaNova(linhas, "top", "plus", sugeridoDe)).toBe(89.9);
    // já tem Plus combinado a R$ 85: o outro Plus entra a R$ 85
    const comPlus = [...linhas, { productId: "top", variantId: "plus", unitPrice: 85 }];
    expect(precoDaCelulaNova(comPlus, "top", "plus2", sugeridoDe)).toBe(85);
  });

  it("modelo sem preço por tamanho: uma faixa só, a conta de antes", () => {
    const igual = () => 49.9;
    expect(precoDaCelulaNova([{ productId: "r", variantId: "p", unitPrice: 32 }], "r", "m", igual)).toBe(32);
    // linhas divergindo, ou modelo fora do pedido: o sugerido
    expect(
      precoDaCelulaNova(
        [{ productId: "r", variantId: "p", unitPrice: 32 }, { productId: "r", variantId: "g", unitPrice: 30 }],
        "r",
        "m",
        igual
      )
    ).toBe(49.9);
    expect(precoDaCelulaNova([], "r", "m", igual)).toBe(49.9);
    // linha de OUTRO modelo, ou sem vínculo, não conta
    expect(precoDaCelulaNova([{ productId: "x", variantId: "p", unitPrice: 1 }, { productId: "r", variantId: "", unitPrice: 2 }], "r", "m", igual)).toBe(49.9);
  });

  it("a faixa é o modelo + o preço sugerido em centavos", () => {
    expect(chaveDaFaixa("top", 89.9)).toBe("top:8990");
    expect(chaveDaFaixa("top", 79.9)).not.toBe(chaveDaFaixa("top", 89.9));
  });
});

describe("etapa 3 · o que a FICHA grava", () => {
  it("igual ao preço da peça não é preço próprio; vazio e zero também não", () => {
    expect(decidirPrecoProprio(89.9, 79.9)).toBe(89.9);
    expect(decidirPrecoProprio(79.9, 79.9)).toBeNull();
    expect(decidirPrecoProprio(79.904, 79.9)).toBeNull();
    expect(decidirPrecoProprio(null, 79.9)).toBeNull();
    expect(decidirPrecoProprio(0, 79.9)).toBeNull();
    expect(decidirPrecoProprio(89.999, 79.9)).toBe(90);
  });

  it("só grava quando MUDOU (nulo, zero e ausente são 'segue o modelo')", () => {
    expect(mudouPrecoProprio(null, null)).toBe(false);
    expect(mudouPrecoProprio(0, null)).toBe(false);
    expect(mudouPrecoProprio(undefined, null)).toBe(false);
    expect(mudouPrecoProprio(89.9, 89.9)).toBe(false);
    expect(mudouPrecoProprio(89.9, null)).toBe(true);
    expect(mudouPrecoProprio(null, 89.9)).toBe(true);
    expect(mudouPrecoProprio(89.9, 92)).toBe(true);
  });

  it("a cor nova herda o preço do TAMANHO dela — só quando as irmãs concordam", () => {
    const irmas = [
      { size: "Plus", retailPrice: 89.9, wholesalePrice: 60 },
      { size: "Plus", retailPrice: 89.9, wholesalePrice: null },
      { size: "Único", retailPrice: null, wholesalePrice: null },
    ];
    expect(precoHerdadoDoTamanho(irmas, "Plus")).toEqual({ retailPrice: 89.9, wholesalePrice: null });
    expect(precoHerdadoDoTamanho(irmas, " Plus ")).toEqual({ retailPrice: 89.9, wholesalePrice: null });
    expect(precoHerdadoDoTamanho(irmas, "Único")).toEqual({ retailPrice: null, wholesalePrice: null });
    // tamanho que ainda não existe na peça: segue o modelo
    expect(precoHerdadoDoTamanho(irmas, "GG")).toEqual({ retailPrice: null, wholesalePrice: null });
  });

  it("a ficha edita por TAMANHO: um campo vale para todas as cores dele", () => {
    const t = tamanhosDaFicha([
      { id: "1", size: "Único", varejo: null, atacado: null },
      { id: "2", size: "Plus", varejo: 89.9, atacado: 60 },
      { id: "3", size: "Plus", varejo: 89.9, atacado: null },
      { id: "4", size: "Único", varejo: null, atacado: null },
    ]);
    expect(t).toEqual([
      { size: "Único", ids: ["1", "4"], varejo: null, atacado: null, varejoVaria: false, atacadoVaria: false },
      // o atacado diverge entre as cores do Plus: o campo diz "varia", não um número qualquer
      { size: "Plus", ids: ["2", "3"], varejo: 89.9, atacado: null, varejoVaria: false, atacadoVaria: true },
    ]);
  });
});

describe("etapa 3 · o catálogo de revenda com dois tamanhos da mesma cor", () => {
  it("o card usa o MAIOR preço pago: a margem não vende o Plus abaixo dela", () => {
    const cards = cardsDoPedido([
      { categoria: "Tops", pago: 79.9, quantidade: 2, productId: "top", nome: "Top", cor: "Preto" },
      { categoria: "Tops", pago: 89.9, quantidade: 1, productId: "top", nome: "Top", cor: "Preto" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ pago: 89.9, pecas: 3 });
  });
});

describe("etapa 3 · o preço por LINHA não some no meio da digitação", () => {
  it("o modelo que divergiu continua por linha mesmo quando os preços se igualam", () => {
    let modo = modelosPorLinha(new Set(), [{ chave: "top", diverge: true }, { chave: "regata", diverge: false }]);
    expect([...modo]).toEqual(["top"]);
    // digitando "50" a caminho de "500": os dois tamanhos ficam iguais por um instante
    modo = modelosPorLinha(modo, [{ chave: "top", diverge: false }, { chave: "regata", diverge: false }]);
    expect(modo.has("top")).toBe(true);
    expect(modo.has("regata")).toBe(false);
  });

  it("o modelo que sai do pedido sai do modo por linha", () => {
    const modo = modelosPorLinha(new Set(["top"]), [{ chave: "regata", diverge: false }]);
    expect(modo.size).toBe(0);
  });
});
