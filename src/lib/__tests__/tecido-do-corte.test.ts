// Guarda RN-123 — no corte se escolhe o TECIDO e a COR (os rolos são
// repartidos por baixo), e a nota não cria um tecido por cor.
import { describe, expect, it } from "vitest";
import {
  deOndeSai,
  repartirNosRolos,
  rolosDoCorte,
  tecidosComSaldo,
  type RoloComSaldo,
} from "@/lib/producao/tecido-do-corte";
import { fichaDaDescricao, nomeEmComum, nomesDoMesmoArtigo } from "@/lib/producao/nota-de-tecido-regra";

const rolo = (id: string, fabricId: string, color: string, kg: number, dia: string, extra: Partial<RoloComSaldo> = {}): RoloComSaldo => ({
  id,
  fabricId,
  fabricName: fabricId === "viva" ? "Viva Light Liso" : "Suplex",
  color,
  remainingKg: kg,
  yieldMPerKg: 2.4,
  widthM: 1.6,
  pricePerKg: 50,
  arrivedAt: `2026-12-${dia}T12:00:00.000Z`,
  ...extra,
});

const estoque = [
  rolo("r3", "viva", "Vinho", 31.93, "20"),
  rolo("r1", "viva", "Vinho", 10.5, "05"),
  rolo("r2", "viva", "vinho ", 4, "10"),
  rolo("r4", "viva", "Azul Céu", 28.27, "20"),
  rolo("r5", "suplex", "Vinho", 7, "01"),
  rolo("r6", "viva", "Preto", 0, "01"),
];

describe("tecido × cor no corte (RN-123)", () => {
  it("os rolos viram TECIDO e, dentro dele, COR — o peso de cada rolo some da escolha", () => {
    const t = tecidosComSaldo(estoque);
    expect(t.map((x) => x.fabricName)).toEqual(["Suplex", "Viva Light Liso"]);
    const viva = t[1];
    // "Vinho" e "vinho " são a mesma cor; rolo zerado não entra
    expect(viva.cores.map((c) => c.color)).toEqual(["Azul Céu", "Vinho"]);
    const vinho = viva.cores[1];
    expect(vinho.remainingKg).toBe(46.43);
    // do mais antigo para o mais novo
    expect(vinho.rolos.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("reparte os quilos do mais antigo para o mais novo, fechando no grama", () => {
    const vinho = tecidosComSaldo(estoque)[1].cores[1];
    const r = repartirNosRolos(vinho.rolos, 20);
    expect(r).toEqual({
      ok: true,
      rolos: [
        { rollId: "r1", kg: 10.5 },
        { rollId: "r2", kg: 4 },
        { rollId: "r3", kg: 5.5 },
      ],
    });
    // cabe no primeiro rolo: só ele
    expect(repartirNosRolos(vinho.rolos, 3)).toEqual({ ok: true, rolos: [{ rollId: "r1", kg: 3 }] });
    // tudo o que há, até o grama
    const tudo = repartirNosRolos(vinho.rolos, 46.43);
    expect(tudo.ok && tudo.rolos.reduce((a, x) => a + Math.round(x.kg * 1000), 0)).toBe(46430);
  });

  it("pediu mais do que há: não reparte, e diz quanto há", () => {
    const vinho = tecidosComSaldo(estoque)[1].cores[1];
    expect(repartirNosRolos(vinho.rolos, 46.44)).toEqual({ ok: false, disponivel: 46.43 });
    expect(repartirNosRolos(vinho.rolos, 0)).toEqual({ ok: false, disponivel: 46.43 });
    expect(repartirNosRolos(vinho.rolos, NaN)).toEqual({ ok: false, disponivel: 46.43 });
  });

  it("as linhas da janela viram a lista de rolos da porta — a mesma cor em duas linhas SOMA", () => {
    const t = tecidosComSaldo(estoque);
    const r = rolosDoCorte(t, [
      { fabricId: "viva", color: "Vinho", kg: 8 },
      { fabricId: "viva", color: "VINHO", kg: 4 },
      { fabricId: "viva", color: "Azul Céu", kg: 5 },
      { fabricId: "viva", color: "Azul Céu", kg: NaN }, // linha sem quilos: ignorada
    ]);
    expect(r).toEqual({
      ok: true,
      rolos: [
        { rollId: "r1", kg: 10.5 },
        { rollId: "r2", kg: 1.5 },
        { rollId: "r4", kg: 5 },
      ],
    });
    // nenhum rolo aparece duas vezes (a porta recusa)
    expect(r.ok && new Set(r.rolos.map((x) => x.rollId)).size).toBe(3);
    // o Vinho do Suplex é OUTRO tecido: não empresta rolo
    expect(rolosDoCorte(t, [{ fabricId: "suplex", color: "Vinho", kg: 7.5 }])).toEqual({
      ok: false,
      frase: "Suplex — Vinho: há 7,00 kg em estoque e o corte pede 7,50 kg.",
    });
    expect(rolosDoCorte(t, [{ fabricId: "viva", color: "Rosa", kg: 1 }]).ok).toBe(false);
  });
});

describe("achados da revisão (RN-123)", () => {
  it("resto de conta não é tecido: rolo com menos de 1 grama não põe a cor na lista", () => {
    const resto = 0.1 + 0.2 - 0.3; // 5,5e-17: maior que zero, e não é tecido
    expect(resto).toBeGreaterThan(0);
    const t = tecidosComSaldo([rolo("p", "viva", "Preto", resto, "01"), rolo("v", "viva", "Vinho", 2, "01")]);
    expect(t[0].cores.map((c) => c.color)).toEqual(["Vinho"]);
    // o tecido que só tem resto nem aparece
    expect(tecidosComSaldo([rolo("p", "viva", "Preto", 0.0004, "01")])).toEqual([]);
  });

  it("diz de quais rolos o corte sai quando passa por mais de um lote", () => {
    const vinho = tecidosComSaldo([
      rolo("r3", "viva", "Vinho", 31.93, "20", { lotCode: "NF 556000" }),
      rolo("r1", "viva", "Vinho", 10, "05", { lotCode: "NF 555841" }),
    ])[0].cores[0];
    expect(deOndeSai(vinho, 12.5)).toBe(
      "Sai de 2 rolos, do mais antigo para o mais novo: 10,00 kg do NF 555841 + 2,50 kg do NF 556000."
    );
    // cabe num rolo só, não cabe, ou sem número: não diz nada
    expect(deOndeSai(vinho, 10)).toBeNull();
    expect(deOndeSai(vinho, 99)).toBeNull();
    expect(deOndeSai(vinho, NaN)).toBeNull();
  });
});

describe("a nota não cria um tecido por cor (RN-123)", () => {
  const ficha = "92% POLIAMIDA+8% ELASTANO largura 1,600m gramatura 260gr/m2 IBC";
  const linhas = [
    `VIVA LIGHT LISO TECIDOS DE MALHA OHANA PAC ${ficha}`,
    `VIVA LIGHT LISO TECIDOS DE MALHA RUBY WINE PAC ${ficha}`,
    `VIVA LIGHT LISO CACTO PAC TECIDOS DE MALHA ${ficha}`,
    `VIVA LIGHT LISO 0005 PRETO PAC TECIDOS DE MALHA ${ficha}`,
  ];

  it("o nome em comum é o começo igual — com pelo menos duas palavras", () => {
    expect(nomeEmComum(["VIVA LIGHT LISO TECIDOS DE MALHA OHANA PAC", "Viva  Light Liso CACTO PAC"])).toBe("VIVA LIGHT LISO");
    expect(nomeEmComum(["VIVA LIGHT LISO", "VIVA SOFT"])).toBeNull(); // uma palavra só
    expect(nomeEmComum(["SUPLEX LISO", "POLIAMIDA LISA"])).toBeNull();
    expect(nomeEmComum(["0005 0001 PRETO", "0005 0001 BRANCO"])).toBeNull(); // só número
    expect(nomeEmComum(["VIVA LIGHT LISO"])).toBeNull(); // uma linha só
  });

  it("linhas do mesmo artigo ganham o MESMO nome sugerido (viram um tecido só)", () => {
    const fichas = linhas.map((d) => fichaDaDescricao(d, ""));
    expect(new Set(fichas.map((f) => f.name)).size).toBe(4); // antes: quatro tecidos
    expect(nomesDoMesmoArtigo(fichas)).toEqual(Array(4).fill("VIVA LIGHT LISO"));
  });

  it("outra gramatura, outra composição ou ficha que não foi lida: o nome fica como está", () => {
    const outra = fichaDaDescricao("VIVA LIGHT LISO TECIDOS DE MALHA OHANA PAC 92% POLIAMIDA+8% ELASTANO largura 1,600m gramatura 180gr/m2", "");
    const semFicha = fichaDaDescricao("VIVA LIGHT LISO TECIDOS DE MALHA BUTTER PAC", "");
    const fichas = [...linhas.slice(0, 2).map((d) => fichaDaDescricao(d, "")), outra, semFicha];
    expect(nomesDoMesmoArtigo(fichas)).toEqual(["VIVA LIGHT LISO TECIDOS DE MALHA", "VIVA LIGHT LISO TECIDOS DE MALHA", null, null]);
    // duas linhas sem ficha lida nunca são juntadas
    expect(nomesDoMesmoArtigo([semFicha, semFicha])).toEqual([null, null]);
  });
});
