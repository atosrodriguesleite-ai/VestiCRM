// Guarda RN-122
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  corNaDescricao,
  ehQuilo,
  ehRemessa,
  fichaDaDescricao,
  lerNotaDeTecido,
  precoPorKg,
  sugerirLinha,
  tecidoParecido,
} from "../producao/nota-de-tecido-regra";

/**
 * A NOTA FISCAL DE TECIDO VIRA ESTOQUE DE TECIDO (RN-122). A amostra tem a
 * forma da nota que o dono mandou (fornecedor de malha, duas cores do mesmo
 * tecido, em kg). O que grava no banco é provado em
 * `scripts/e2e-nota-de-tecido.ts`, contra o Postgres local.
 */
const xml = readFileSync(join(process.cwd(), "scripts/amostras/nota-de-tecido.xml"), "utf8");
const ler = (x: string) => {
  const r = lerNotaDeTecido(x);
  if (!r.ok) throw new Error(r.frase);
  return r.nota;
};

describe("a leitura do XML", () => {
  it("cabeçalho: chave, número, fornecedor, data e total", () => {
    const n = ler(xml);
    expect(n.chave).toBe("42261281303463000477550030005558411065546780");
    expect(n.numero).toBe("555841");
    expect(n.emitente).toEqual({ nome: "TEXTIL FARBE S.A.", cnpj: "81303463000477" });
    expect(n.emitidaEm).toBe("2026-12-18");
    expect(n.valorTotal).toBe(3924.66);
    expect(n.autorizada).toBe(true);
    expect(n.destinatario.nome).toBe("TOQUE LEVE LTDA");
  });
  it("as linhas: quilos e valor de cada tecido, e o valor do quilo é a conta", () => {
    const [branco, preto] = ler(xml).itens;
    expect(branco).toMatchObject({ n: 1, codigo: "80046883", quantidade: 15.38, valorTotal: 897.27, emKg: true });
    expect(preto).toMatchObject({ n: 2, codigo: "80046884", quantidade: 47.97, valorTotal: 3027.39, emKg: true });
    expect(precoPorKg(branco.valorTotal, branco.quantidade)).toBe(58.3401);
    expect(precoPorKg(preto.valorTotal, preto.quantidade)).toBe(63.1101);
  });
  it("o desconto da linha sai do valor antes de virar custo", () => {
    const n = ler(xml.replace("<vProd>897.27</vProd>", "<vProd>897.27</vProd><vDesc>97.27</vDesc>"));
    expect(n.itens[0].valorTotal).toBe(800);
  });
  it("recusa o que não é nota, a nota não autorizada e a linha torta — com frase", () => {
    expect(lerNotaDeTecido("%PDF-1.4 qualquer coisa")).toMatchObject({ ok: false });
    expect(lerNotaDeTecido("")).toMatchObject({ ok: false });
    const cancelada = lerNotaDeTecido(xml.replace("<cStat>100</cStat>", "<cStat>101</cStat>"));
    expect(cancelada.ok).toBe(false);
    if (!cancelada.ok) expect(cancelada.frase).toContain("não está autorizada");
    expect(lerNotaDeTecido(xml.replace("<qCom>15.3800</qCom>", "<qCom>15,38</qCom>")).ok).toBe(false);
    expect(lerNotaDeTecido(xml.replace('nItem="2"', 'nItem="1"')).ok).toBe(false);
  });
  it("XML sem protocolo entra, mas avisa (autorizada = null)", () => {
    const sem = xml.replace(/<protNFe[\s\S]*<\/protNFe>/, "");
    expect(ler(sem).autorizada).toBeNull();
  });
  it("unidade: só quilo é quilo", () => {
    for (const u of ["KG", "kg", "Kg.", "QUILO", "KGS"]) expect(ehQuilo(u)).toBe(true);
    for (const u of ["M", "MT", "UN", "RL", "", "PC"]) expect(ehQuilo(u)).toBe(false);
    const emMetro = ler(xml.replace("<uCom>KG</uCom>", "<uCom>MT</uCom>"));
    expect(emMetro.itens[0].emKg).toBe(false);
  });
  it("nota de REMESSA é reconhecida (natureza ou CFOP) — a tela avisa do risco da nota de venda em dobro", () => {
    const n = ler(xml);
    expect(n.natureza).toContain("Remessa");
    expect(n.remessa).toBe(true);
    expect(ehRemessa("Venda de producao do estabelecimento", ["6101"])).toBe(false);
    expect(ehRemessa("Venda", ["6924"])).toBe(true);
    expect(ehRemessa("REMESSA P/ INDUSTRIALIZACAO", [])).toBe(true);
  });
  it("valor do quilo nunca divide por zero", () => {
    expect(precoPorKg(100, 0)).toBe(0);
    expect(precoPorKg(100, -1)).toBe(0);
  });
});

describe("reconhecer o tecido e a cor", () => {
  const desc = ler(xml).itens[1].descricao;
  it("a cor escrita na descrição: palavra inteira, a mais longa vence", () => {
    expect(corNaDescricao(desc, ["Branco", "Preto"])).toBe("Preto");
    expect(corNaDescricao("MALHA AZUL MARINHO 200g", ["Azul", "Azul Marinho"])).toBe("Azul Marinho");
    // "Rosa" não está dentro de "ROSADO"; sem cor conhecida, vazio
    expect(corNaDescricao("TECIDO ROSADO", ["Rosa"])).toBe("");
  });
  it("sem memória, sugere o tecido cujo nome aparece na descrição — e não sorteia no empate", () => {
    const t = [
      { id: "a", name: "POLIAMIDA" },
      { id: "b", name: "Viva Light Liso" },
      { id: "c", name: "Algodão" },
    ];
    expect(tecidoParecido(desc, t)).toBe("b");
    expect(tecidoParecido(desc, [t[0], t[2]])).toBe("a");
    expect(tecidoParecido(desc, [t[2]])).toBeNull();
    expect(tecidoParecido(desc, [{ id: "x", name: "Light" }, { id: "y", name: "malha." }])).toBeNull();
    expect(tecidoParecido(desc, [{ id: "a", name: "POLIAMIDA", active: false }])).toBeNull();
  });
  it("a MEMÓRIA (código do fornecedor) manda mais que o palpite, e traz a cor", () => {
    const item = ler(xml).itens[1];
    const tecidos = [
      { id: "a", name: "POLIAMIDA" },
      { id: "b", name: "Viva Light Liso" },
    ];
    const s = sugerirLinha(item, [{ productCode: "80046884", fabricId: "a", color: "Preto fosco" }], tecidos, ["Preto"]);
    expect(s).toMatchObject({ fabricId: "a", color: "Preto fosco", origem: "lembrado" });
    // memória para tecido DESATIVADO não vale: a janela só lista os ativos
    const desativado = sugerirLinha(
      item,
      [{ productCode: "80046884", fabricId: "a", color: "Preto fosco" }],
      [{ id: "a", name: "POLIAMIDA", active: false }, tecidos[1]],
      ["Preto"]
    );
    expect(desativado).toMatchObject({ fabricId: "b", origem: "parecido" });
    // memória para tecido que não existe mais não vale
    const orfa = sugerirLinha(item, [{ productCode: "80046884", fabricId: "zzz", color: "X" }], tecidos, ["Preto"]);
    expect(orfa).toMatchObject({ fabricId: "b", color: "Preto", origem: "parecido" });
    expect(sugerirLinha(item, [], [], [])).toMatchObject({ fabricId: null, color: "", origem: null });
  });
  it("a ficha do tecido novo sai da descrição: nome sem a cor, largura, gramatura, rendimento", () => {
    const f = fichaDaDescricao(desc, "Preto");
    expect(f.name).toBe("VIVA LIGHT LISO 0005 PAC TECIDOS DE MALHA");
    expect(f.widthM).toBe(1.6);
    expect(f.grammage).toBe(260);
    expect(f.yieldMPerKg).toBe(2.4); // 1000 ÷ (260 × 1,6)
    expect(f.composition).toBe("92% POLIAMIDA+8% ELASTANO");
    expect(fichaDaDescricao("TECIDO QUALQUER", "")).toMatchObject({ name: "TECIDO QUALQUER", widthM: null, yieldMPerKg: null });
  });
});
