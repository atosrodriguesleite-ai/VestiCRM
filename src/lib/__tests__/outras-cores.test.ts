// Guarda RN-121
import { describe, it, expect } from "vitest";
import {
  corUnica,
  montarCopias,
  padraoDoSku,
  sugerirCodigo,
  sugerirNome,
  sugerirSigla,
  trocarCorNoTexto,
  validarCopias,
} from "@/lib/outras-cores-regra";

/**
 * O MODELO EM OUTRAS CORES (RN-121): o que é sugerido para cada cópia e o que
 * é recusado. O caso de verdade é o do dono: "Decote Quadrada Com Manga",
 * código "DQM - MARINHO", cor Marinho, SKU das variações "DQM-MAR-P".
 */

const grade = (cor: string, sigla: string | null) =>
  ["P", "M", "G"].map((size) => ({ color: cor, size, sku: sigla ? `DQM-${sigla}-${size}` : null }));
const dqm = { name: "Decote Quadrada Com Manga", sku: "DQM - MARINHO", variants: grade("Marinho", "MAR") };

describe("a cor do modelo", () => {
  it("só existe quando o modelo tem UMA cor", () => {
    expect(corUnica(grade("Marinho", null))).toBe("Marinho");
    expect(corUnica([...grade("Marinho", null), ...grade("Preto", null)])).toBeNull();
    expect(corUnica([{ color: "Marinho" }, { color: " marinho " }])).toBe("Marinho");
  });
});

describe("o código e o nome sugeridos", () => {
  it("troca a cor no código, no jeito em que ele está escrito", () => {
    expect(sugerirCodigo("DQM - MARINHO", "Marinho", "Preto")).toBe("DQM - PRETO");
    expect(sugerirCodigo("dqm-marinho", "Marinho", "Preto")).toBe("dqm-preto");
    expect(sugerirCodigo("DQM - MARINHO", "Marinho", "Azul Céu")).toBe("DQM - AZUL CEU");
  });

  it("acha a cor pela palavra mais longa dela (Azul Marinho escrito só MARINHO)", () => {
    expect(sugerirCodigo("DQM - MARINHO", "Azul Marinho", "Verde Militar")).toBe("DQM - VERDE MILITAR");
  });

  it("sem a cor no código, acrescenta a cor nova no fim", () => {
    expect(sugerirCodigo("DQM", "Marinho", "Preto")).toBe("DQM - PRETO");
    expect(sugerirCodigo("VES-021", null, "Preto")).toBe("VES-021 - PRETO");
  });

  it("o nome só muda quando traz a cor; senão fica igual", () => {
    expect(sugerirNome("Decote Quadrada Com Manga", "Marinho", "Preto")).toBe("Decote Quadrada Com Manga");
    expect(sugerirNome("Regata Alça — Marinho", "Marinho", "Preto")).toBe("Regata Alça — Preto");
    expect(sugerirNome("Regata Alça Café", "Café", "Off-white")).toBe("Regata Alça Off-white");
  });

  it("só troca palavra INTEIRA, e palavra curta da cor não conta", () => {
    expect(trocarCorNoTexto("Blusa Cruzada", "Cru", "Preto").trocou).toBe(false);
    expect(trocarCorNoTexto("Marinheira Listrada", "Marinho", "Preto").trocou).toBe(false);
    // cor de duas palavras: "Azul" sozinho no nome é trocado (tem 4 letras)…
    expect(trocarCorNoTexto("Blusa Azul", "Azul Bebê", "Rosa").texto).toBe("Blusa Rosa");
    // …mas "Off" (3 letras) de Off White não troca "Off" solto
    expect(trocarCorNoTexto("Blusa Off Shoulder", "Off Nude", "Preto").trocou).toBe(false);
  });
});

describe("o SKU das variações", () => {
  it("descobre onde a cor mora no SKU e a sigla de hoje", () => {
    expect(padraoDoSku(dqm.variants)).toMatchObject({ sigla: "MAR", palavra: 0 });
    // a sigla da ÚLTIMA palavra (Azul Marinho → MAR)
    expect(padraoDoSku(grade("Azul Marinho", "MAR"))).toMatchObject({ sigla: "MAR", palavra: 1 });
  });

  it("sem certeza, não há padrão (e as cópias nascem sem SKU)", () => {
    expect(padraoDoSku(grade("Marinho", null))).toBeNull(); // sem SKU
    expect(padraoDoSku(grade("Marinho", "XYZ"))).toBeNull(); // o SKU não traz a cor
    expect(padraoDoSku([...grade("Marinho", "MAR"), ...grade("Preto", "PRE")])).toBeNull(); // duas cores
    const metade = grade("Marinho", "MAR");
    metade[1] = { ...metade[1], sku: null };
    expect(padraoDoSku(metade)).toBeNull(); // uma variação sem SKU
  });

  it("o pedaço que é o TAMANHO nunca é lido como cor", () => {
    // cor "Mel", tamanho "M": o "M" do fim é tamanho; a cor é o "MEL"
    const v = [{ color: "Mel", size: "M", sku: "RG-MEL-M" }];
    expect(padraoDoSku(v)).toMatchObject({ sigla: "MEL" });
  });

  it("a sigla nova tem o tamanho e o jeito da antiga", () => {
    const p = padraoDoSku(dqm.variants)!;
    expect(sugerirSigla(p, "Preto")).toBe("PRE");
    expect(sugerirSigla(p, "Café")).toBe("CAF");
    const p2 = padraoDoSku(grade("Azul Marinho", "MAR"))!;
    expect(sugerirSigla(p2, "Verde Militar")).toBe("MIL");
    expect(sugerirSigla(p2, "Preto")).toBe("PRE");
  });
});

describe("achados da revisão", () => {
  it("o NOME nunca perde o acento da cor nova; o código sem acento, sim", () => {
    expect(sugerirNome("Blusa Marinho", "Marinho", "Café")).toBe("Blusa Café");
    expect(sugerirCodigo("BLU - MARINHO", "Marinho", "Café")).toBe("BLU - CAFE");
  });

  it("código com a SIGLA da cor troca a sigla (RQD-MAR → RQD-PRE)", () => {
    const variants = ["P", "M"].map((size) => ({ color: "Marinho", size, sku: `RQD-MAR-${size}` }));
    const [c] = montarCopias({ name: "Regata Quadrada", sku: "RQD-MAR", variants }, [{ cor: "Preto" }]);
    expect(c.codigo).toBe("RQD-PRE");
  });

  it("o primeiro pedaço do SKU com 2 letras é o MODELO, não a cor", () => {
    const variants = ["P", "M"].map((size) => ({ color: "Marinho", size, sku: `MA-001-${size}` }));
    expect(padraoDoSku(variants)).toBeNull();
  });
});

describe("as cópias montadas", () => {
  it("o caso do dono: mesmo nome, código e SKU com a cor nova, mesmos tamanhos", () => {
    const [preto, vinho] = montarCopias(dqm, [{ cor: "Preto" }, { cor: "Vinho" }]);
    expect(preto).toEqual({
      cor: "Preto",
      nome: "Decote Quadrada Com Manga",
      codigo: "DQM - PRETO",
      sigla: "PRE",
      variacoes: [
        { size: "P", sku: "DQM-PRE-P" },
        { size: "M", sku: "DQM-PRE-M" },
        { size: "G", sku: "DQM-PRE-G" },
      ],
    });
    expect(vinho.codigo).toBe("DQM - VINHO");
    expect(vinho.variacoes.map((v) => v.sku)).toEqual(["DQM-VIN-P", "DQM-VIN-M", "DQM-VIN-G"]);
  });

  it("o que a pessoa digitou vale no lugar do sugerido", () => {
    const [c] = montarCopias(dqm, [{ cor: "Preto", nome: "Decote Preto", codigo: "DQM-PT", sigla: "PT" }]);
    expect(c).toMatchObject({ nome: "Decote Preto", codigo: "DQM-PT", sigla: "PT" });
    expect(c.variacoes[0].sku).toBe("DQM-PT-P");
  });

  it("modelo sem padrão de SKU: as variações nascem sem SKU, nunca com o da origem", () => {
    const [c] = montarCopias({ ...dqm, variants: grade("Marinho", "XYZ") }, [{ cor: "Preto" }]);
    expect(c.sigla).toBeNull();
    expect(c.variacoes.every((v) => v.sku === null)).toBe(true);
  });
});

describe("o que é recusado", () => {
  const frases = (ajustes: Parameters<typeof montarCopias>[1], existentes?: Parameters<typeof validarCopias>[2]) =>
    validarCopias(dqm, montarCopias(dqm, ajustes), existentes).map((r) => `${r.cor}|${r.campo}`);

  it("lote limpo passa", () => {
    expect(frases([{ cor: "Preto" }, { cor: "Vinho" }])).toEqual([]);
  });

  it("a cor que o modelo já é, e a cor repetida no lote", () => {
    expect(frases([{ cor: "marinho" }])).toContain("marinho|cor");
    expect(frases([{ cor: "Preto" }, { cor: "PRETO" }])).toContain("PRETO|cor");
  });

  it("código que já existe na loja (acento, caixa e espaço não contam) ou repetido no lote", () => {
    expect(frases([{ cor: "Preto" }], { codigos: ["dqm-preto", "DQM -  PRETO"], skus: [] })).toEqual(["Preto|codigo"]);
    expect(frases([{ cor: "Preto", codigo: "DQM - MARINHO" }])).toEqual(["Preto|codigo"]);
    expect(frases([{ cor: "Preto", codigo: "X" }, { cor: "Vinho", codigo: "x" }])).toEqual(["Vinho|codigo"]);
  });

  it("SKU que já existe na loja, igual ao da origem ou repetido entre duas cores do lote", () => {
    expect(frases([{ cor: "Preto" }], { codigos: [], skus: ["dqm-pre-m"] })).toEqual(["Preto|sigla"]);
    expect(frases([{ cor: "Preto", sigla: "MAR" }])).toEqual(["Preto|sigla"]);
    // Verde Militar e Verde Musgo dariam a mesma sigla "VER": a segunda é recusada
    expect(frases([{ cor: "Verde Militar" }, { cor: "Verde Musgo" }])).toEqual(["Verde Musgo|sigla"]);
  });

  it("campo em branco e sigla com espaço", () => {
    expect(frases([{ cor: "Preto", nome: " ", codigo: "", sigla: "" }]).sort()).toEqual(
      ["Preto|codigo", "Preto|nome", "Preto|sigla"].sort()
    );
    expect(frases([{ cor: "Preto", sigla: "P R" }])).toEqual(["Preto|sigla"]);
  });
});
