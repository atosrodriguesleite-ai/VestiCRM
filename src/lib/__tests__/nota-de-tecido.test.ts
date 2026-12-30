// Guarda RN-122
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  corNaDescricao,
  ehQuilo,
  ehRemessa,
  fichaDaDescricao,
  coresDoFornecedor,
  lerNotaDeTecido,
  mioloQueMuda,
  reconhecerPeloNome,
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

  describe("código novo, nome conhecido (o histórico do fornecedor)", () => {
    // as descrições têm a forma da nota de verdade do dono (print de 30/12/2026)
    const d = (cor: string) =>
      `VIVA LIGHT LISO TECIDOS DE MALHA ${cor} PAC 92% POLIAMIDA+8% ELASTANO largura 1,600m gramatura 260gr/m2 IBC`;
    const outro = (cor: string) =>
      `VIVA SOFT CANELADO TECIDOS DE MALHA ${cor} PAC 90% POLIESTER+10% ELASTANO largura 1,500m gramatura 180gr/m2 IBC`;
    const historico = [
      { productCode: "1", fabricId: "poli", color: "Vinho", description: d("RUBY WINE") },
      { productCode: "2", fabricId: "poli", color: "Preto", description: d("PRETO") },
    ];
    const tecidos = [
      { id: "poli", name: "POLIAMIDA" },
      { id: "soft", name: "Canelado" },
    ];
    const vale = () => true;

    it("o pedaço que muda entre duas descrições é o nome da cor, com os vizinhos", () => {
      expect(mioloQueMuda(d("RUBY WINE"), d("PRETO"))).toEqual({ deA: "ruby wine", deB: "preto", antes: "malha", depois: "pac" });
      // descrições iguais, ou que mudam demais, não ensinam nada
      expect(mioloQueMuda(d("PRETO"), d("PRETO"))).toBeNull();
      expect(mioloQueMuda(d("PRETO"), outro("PRETO"))).toBeNull();
      // só número mudando (gramatura) não é cor
      expect(mioloQueMuda("MALHA LISA PRETA 260 GR IBC", "MALHA LISA PRETA 180 GR IBC")).toBeNull();
    });

    it("aprende como o fornecedor chama a cor — e nome com duas cores daqui é dúvida", () => {
      const cores = coresDoFornecedor(historico);
      const de = (lista: typeof cores, nome: string) => lista.find((c) => c.nome === nome)?.cor;
      expect(de(cores, "ruby wine")).toBe("Vinho");
      expect(de(cores, "preto")).toBe("Preto");
      expect(cores.find((c) => c.nome === "ruby wine")).toMatchObject({ antes: "malha", depois: "pac" });
      // uma linha só não ensina (não dá para saber qual palavra é a cor)
      expect(coresDoFornecedor([historico[0]])).toHaveLength(0);
      const brigando = coresDoFornecedor([
        ...historico,
        { productCode: "3", fabricId: "soft", color: "Bordô", description: outro("RUBY WINE") },
        { productCode: "4", fabricId: "soft", color: "Branco", description: outro("BRANCO") },
      ]);
      expect(de(brigando, "ruby wine")).toBeUndefined();
      expect(de(brigando, "branco")).toBe("Branco");
    });

    it("nome aprendido pela metade só vale no MESMO lugar (achado da revisão)", () => {
      // AZUL MARINHO e AZUL ROYAL: o que muda é só "marinho"/"royal", depois de "azul"
      const azuis = [
        { productCode: "1", fabricId: "poli", color: "Azul Marinho", description: d("AZUL MARINHO") },
        { productCode: "2", fabricId: "poli", color: "Azul Royal", description: d("AZUL ROYAL") },
      ];
      expect(coresDoFornecedor(azuis).find((c) => c.nome === "royal")).toMatchObject({ antes: "azul", cor: "Azul Royal" });
      // VERDE ROYAL não é Azul Royal
      expect(reconhecerPeloNome(d("VERDE ROYAL"), azuis, vale).color).toBeNull();
      expect(sugerirLinha({ codigo: "9", descricao: d("VERDE ROYAL") }, azuis, tecidos, []).color).toBe("");
    });

    it("outro ARTIGO não passa por outra cor (achado da revisão)", () => {
      const suplex = [{ productCode: "1", fabricId: "liso", color: "Preto", description: "MALHA SUPLEX LISA PRETO IBC" }];
      expect(reconhecerPeloNome("MALHA SUPLEX CANELADA PRETO IBC", suplex, vale).fabricId).toBeNull();
      // nem com duas cores no histórico: o que muda aqui é o artigo E a cor
      const duas = [...suplex, { productCode: "2", fabricId: "liso", color: "Branco", description: "MALHA SUPLEX LISA BRANCO IBC" }];
      expect(reconhecerPeloNome("MALHA SUPLEX CANELADA PRETO IBC", duas, vale).fabricId).toBeNull();
      expect(reconhecerPeloNome("MALHA SUPLEX CANELADA BRANCO IBC", duas, vale).fabricId).toBeNull();
      // a cor nova do MESMO artigo passa: o pedaço da lembrada é a cor que a loja deu
      expect(reconhecerPeloNome("MALHA SUPLEX LISA VERDE IBC", suplex, vale).fabricId).toBe("liso");
      // uma cor só, com nome que não é o da loja: não há prova de onde mora a cor
      const soVinho = [historico[0]];
      expect(reconhecerPeloNome(d("PRETO"), soVinho, vale).fabricId).toBeNull();
      // com duas cores o histórico já sabe onde ela mora
      expect(reconhecerPeloNome(d("AZUL"), historico, vale).fabricId).toBe("poli");
    });

    it("a mesma descrição lançada em dois tecidos é dúvida (achado da revisão)", () => {
      const briga = [
        ...historico,
        { productCode: "7", fabricId: "soft", color: "Preto", description: d("PRETO") },
      ];
      expect(reconhecerPeloNome(d("PRETO"), briga, vale).fabricId).toBeNull();
    });

    it("o histórico é montado uma vez por lista, não a cada linha (achado da revisão)", () => {
      const muitas = Array.from({ length: 300 }, (_, i) => ({
        productCode: String(i),
        fabricId: `t${i % 7}`,
        color: `Cor ${i}`,
        description: d(`TOM${i} NOME`),
      }));
      const t0 = performance.now();
      for (let i = 0; i < 40; i++) reconhecerPeloNome(d(`LINHA${i} NOVA`), muitas, vale);
      expect(performance.now() - t0).toBeLessThan(1500);
      expect(coresDoFornecedor(muitas)).toBe(coresDoFornecedor(muitas));
    });

    it("descrição igual com código novo: o mesmo tecido e a mesma cor", () => {
      expect(reconhecerPeloNome(d("ruby  wine"), historico, vale)).toEqual({ fabricId: "poli", color: "Vinho" });
      const s = sugerirLinha({ codigo: "CODIGO-NOVO", descricao: d("RUBY WINE") }, historico, tecidos, []);
      expect(s).toMatchObject({ fabricId: "poli", color: "Vinho", origem: "pelo-nome" });
    });

    it("cor nova do mesmo artigo: reconhece o TECIDO; a cor só se o fornecedor já ensinou", () => {
      const nova = sugerirLinha({ codigo: "9", descricao: d("AZUL ROYAL") }, historico, tecidos, ["Azul"]);
      expect(nova).toMatchObject({ fabricId: "poli", color: "Azul", origem: "pelo-nome" });
      const semPista = sugerirLinha({ codigo: "9", descricao: d("BLUE NIGHT") }, historico, tecidos, []);
      expect(semPista).toMatchObject({ fabricId: "poli", color: "", origem: "pelo-nome" });
    });

    it("outro artigo na cor que o fornecedor chama de RUBY WINE: a cor vem do histórico, o tecido não", () => {
      const r = reconhecerPeloNome(outro("RUBY WINE"), historico, vale);
      expect(r).toEqual({ fabricId: null, color: "Vinho" });
      const s = sugerirLinha({ codigo: "9", descricao: outro("RUBY WINE") }, historico, tecidos, []);
      // o tecido cai no palpite de sempre (o nome "Canelado" aparece na descrição)
      expect(s).toMatchObject({ fabricId: "soft", color: "Vinho", origem: "parecido" });
    });

    it("mesma frase com outra gramatura ou composição NÃO é o mesmo tecido", () => {
      const pesado = d("PRETO").replace("260gr", "320gr");
      expect(reconhecerPeloNome(pesado, historico, vale).fabricId).toBeNull();
      const outraFibra = d("PRETO").replace("92% POLIAMIDA+8%", "90% POLIESTER+10%");
      expect(reconhecerPeloNome(outraFibra, historico, vale).fabricId).toBeNull();
    });

    it("histórico que discorda, tecido desativado e o código conhecido", () => {
      const doisTecidos = [...historico, { productCode: "5", fabricId: "soft", color: "Branco", description: d("BRANCO") }];
      expect(reconhecerPeloNome(d("AZUL"), doisTecidos, vale).fabricId).toBeNull();
      expect(reconhecerPeloNome(d("AZUL"), historico, () => false).fabricId).toBeNull();
      // o código conhecido continua mandando, mesmo com a descrição dizendo outra coisa
      const s = sugerirLinha({ codigo: "2", descricao: d("RUBY WINE") }, historico, tecidos, []);
      expect(s).toMatchObject({ fabricId: "poli", color: "Preto", origem: "lembrado" });
      // memória antiga sem descrição não derruba nada
      expect(reconhecerPeloNome(d("AZUL"), [{ productCode: "1", fabricId: "poli", color: "Preto" }], vale)).toEqual({ fabricId: null, color: null });
    });
  });
});
