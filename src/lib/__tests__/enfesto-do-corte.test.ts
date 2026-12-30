// Guarda RN-124, RN-125 — o enfesto como ele é na mesa: folhas por cor, modelos do
// risco (com as vezes), peças = folhas × vezes, e o tecido contado em rolos.
import { describe, expect, it } from "vitest";
import { folhasEmTexto, gradeDoEnfesto, riscoEmTexto } from "@/lib/producao/enfesto-do-corte";
import {
  kgComSobra,
  kgDosRolos,
  partesIguais,
  repartirNosRolos,
  tecidosComSaldo,
  type RoloComSaldo,
} from "@/lib/producao/tecido-do-corte";

describe("peças = folhas da cor × vezes do modelo no risco", () => {
  const cores = [
    { color: "Preto", folhas: 7 },
    { color: "Vermelho", folhas: 5 },
  ];
  const risco = [
    { name: "Baby Look", size: "P", vezes: 2 },
    { name: "Baby Look", size: "GG", vezes: 1 },
    { name: "Alça", size: "M", vezes: 1 },
  ];

  it("o exemplo do dono: preto 7 e vermelho 5, Baby Look P duas vezes", () => {
    const g = gradeDoEnfesto(cores, risco);
    expect(g.folhas).toBe(12);
    expect(g.pecasPorFolha).toBe(4);
    expect(g.pecas).toBe(48);
    expect(g.itens).toEqual([
      { name: "Baby Look", size: "P", color: "Preto", pieces: 14 },
      { name: "Baby Look", size: "P", color: "Vermelho", pieces: 10 },
      { name: "Baby Look", size: "GG", color: "Preto", pieces: 7 },
      { name: "Baby Look", size: "GG", color: "Vermelho", pieces: 5 },
      { name: "Alça", size: "M", color: "Preto", pieces: 7 },
      { name: "Alça", size: "M", color: "Vermelho", pieces: 5 },
    ]);
    expect(g.modelos.map((m) => m.pecas)).toEqual([24, 12, 12]);
    expect(g.cores.map((c) => c.pecas)).toEqual([28, 20]);
    // os totais fecham nos três sentidos
    const soma = (ns: number[]) => ns.reduce((a, n) => a + n, 0);
    expect(soma(g.itens.map((i) => i.pieces))).toBe(g.pecas);
    expect(soma(g.modelos.map((m) => m.pecas))).toBe(g.pecas);
    expect(soma(g.cores.map((c) => c.pecas))).toBe(g.pecas);
  });

  it("o mesmo modelo e tamanho em duas linhas SOMA as vezes; a mesma cor em duas linhas soma as folhas", () => {
    const g = gradeDoEnfesto(
      [...cores, { color: " preto ", folhas: 3 }],
      [...risco, { name: "baby  look", size: "p", vezes: 1 }]
    );
    expect(g.modelos[0]).toMatchObject({ name: "Baby Look", size: "P", vezes: 3 });
    expect(g.cores[0]).toMatchObject({ color: "Preto", folhas: 10 });
    expect(g.itens[0]).toEqual({ name: "Baby Look", size: "P", color: "Preto", pieces: 30 });
  });

  it("linha pela metade não vira peça: sem nome, sem vezes, sem folhas ou número torto", () => {
    const g = gradeDoEnfesto(
      [{ color: "Preto", folhas: 7 }, { color: "Azul", folhas: 0 }, { color: "", folhas: 4 }, { color: "Rosa", folhas: NaN }, { color: "Verde", folhas: -2 }],
      [{ name: "Baby Look", size: "", vezes: 1 }, { name: "", size: "P", vezes: 2 }, { name: "Alça", size: "M", vezes: 0 }, { name: "Regata", size: "G", vezes: 2.9 }]
    );
    expect(g.cores.map((c) => c.color)).toEqual(["Preto"]);
    // modelo sem tamanho vale (tamanho nulo); 2,9 vezes é 2
    expect(g.modelos).toEqual([
      { name: "Baby Look", size: null, vezes: 1, pecas: 7 },
      { name: "Regata", size: "G", vezes: 2, pecas: 14 },
    ]);
    // sem risco, ou sem folhas: nenhuma peça
    expect(gradeDoEnfesto(cores, []).pecas).toBe(0);
    expect(gradeDoEnfesto([], risco).itens).toEqual([]);
  });

  it("o risco e as folhas em uma linha, para o cartão do corte", () => {
    const g = gradeDoEnfesto(cores, risco);
    expect(riscoEmTexto(g)).toBe("Baby Look P ×2 · Baby Look GG · Alça M");
    expect(folhasEmTexto(g)).toBe("Preto 7 · Vermelho 5 (12 folhas)");
    expect(riscoEmTexto(g, 20)).toHaveLength(20);
    expect(folhasEmTexto(gradeDoEnfesto([], risco))).toBe("");
  });
});

describe("o tecido contado em rolos", () => {
  const rolo = (id: string, kg: number, dia: string, weightKg = kg): RoloComSaldo => ({
    id,
    fabricId: "viva",
    fabricName: "Viva Light Liso",
    color: "Preto",
    remainingKg: kg,
    weightKg,
    yieldMPerKg: 2.4,
    widthM: 1.6,
    pricePerKg: 50,
    arrivedAt: `2026-12-${dia}T12:00:00.000Z`,
  });
  const preto = () => tecidosComSaldo([rolo("a", 15.99, "05"), rolo("b", 15.99, "10"), rolo("c", 15.99, "20")])[0].cores[0];

  it("N rolos viram os quilos deles; meio rolo é metade do seguinte", () => {
    expect(kgDosRolos(preto(), 1)).toBe(15.99);
    expect(kgDosRolos(preto(), 2)).toBe(31.98);
    expect(kgDosRolos(preto(), 1.5)).toBe(23.985);
    expect(kgDosRolos(preto(), 3)).toBe(47.97);
    expect(kgDosRolos(preto(), 0.5)).toBe(7.995);
  });

  it("mais rolos do que há, zero ou número torto: nulo (a tela diz que não há)", () => {
    expect(kgDosRolos(preto(), 3.5)).toBeNull();
    expect(kgDosRolos(preto(), 4)).toBeNull();
    expect(kgDosRolos(preto(), 0)).toBeNull();
    expect(kgDosRolos(preto(), NaN)).toBeNull();
    expect(kgDosRolos(preto(), -1)).toBeNull();
  });

  it("o rolo JÁ COMEÇADO sai primeiro, mesmo sendo mais novo — e '1 rolo' é o que resta dele", () => {
    const cor = tecidosComSaldo([rolo("a", 15.99, "05"), rolo("c", 7.995, "20", 15.99)])[0].cores[0];
    expect(cor.comecados).toBe(1);
    expect(cor.rolos.map((r) => r.id)).toEqual(["c", "a"]);
    expect(kgDosRolos(cor, 1)).toBe(7.995);
    // a repartição em kg segue a MESMA fila
    expect(repartirNosRolos(cor.rolos, 10)).toEqual({
      ok: true,
      rolos: [
        { rollId: "c", kg: 7.995 },
        { rollId: "a", kg: 2.005 },
      ],
    });
    // os quilos dos rolos cabem exatos na repartição
    const kg = kgDosRolos(cor, 1.5)!;
    const r = repartirNosRolos(cor.rolos, kg);
    expect(r.ok && r.rolos.reduce((a, x) => a + Math.round(x.kg * 1000), 0)).toBe(Math.round(kg * 1000));
  });

  it("os quilos da nota divididos em rolos iguais fecham no grama", () => {
    expect(partesIguais(47.97, 3)).toEqual([15.99, 15.99, 15.99]);
    expect(partesIguais(30.001, 2)).toEqual([15, 15.001]);
    expect(partesIguais(10, 3)).toEqual([3.333, 3.333, 3.334]);
    expect(partesIguais(31.93, 1)).toEqual([31.93]);
    // número torto de partes vira 1
    expect(partesIguais(31.93, 0)).toEqual([31.93]);
    // a nota tem até 4 casas: um rolo só grava os quilos EXATOS, e em vários
    // o último leva o que falta (achado da revisão)
    expect(partesIguais(31.9345, 1)).toEqual([31.9345]);
    expect(partesIguais(31.9345, 2)).toEqual([15.967, 15.9675]);
    const tres = partesIguais(47.9701, 3);
    expect(tres).toEqual([15.99, 15.99, 15.9901]);
    expect(Math.abs(tres.reduce((a, p) => a + p, 0) - 47.9701)).toBeLessThan(1e-9);
    for (const [kg, n] of [[48.14, 2], [31.02, 7], [0.005, 3]] as const)
      expect(partesIguais(kg, n).reduce((a, p) => a + Math.round(p * 1000), 0)).toBe(Math.round(kg * 1000));
  });
});

describe("a sobra pesada volta para o estoque (RN-125)", () => {
  const rolo = (id: string, kg: number, chegou: string): RoloComSaldo => ({
    id,
    fabricId: "f1",
    fabricName: "Viva Light",
    color: "Vermelho",
    remainingKg: kg,
    weightKg: kg,
    yieldMPerKg: 3,
    widthM: 1.2,
    pricePerKg: 40,
    arrivedAt: chegou,
    lotCode: "NF 1",
  });
  const vermelho = () => tecidosComSaldo([rolo("a", 15, "2026-01-01"), rolo("b", 15, "2026-01-02")])[0].cores[0];

  it("2 rolos de 15 kg com 3,2 kg de sobra baixam 26,8 kg", () => {
    expect(kgComSobra(kgDosRolos(vermelho(), 2)!, 3.2)).toBe(26.8);
  });

  it("a sobra fica no último rolo aberto, que passa a sair primeiro", () => {
    const kg = kgComSobra(30, 3.2)!;
    const r = repartirNosRolos(vermelho().rolos, kg);
    expect(r).toEqual({ ok: true, rolos: [{ rollId: "a", kg: 15 }, { rollId: "b", kg: 11.8 }] });
    // depois do corte: o rolo "a" acabou e o "b" ficou com a sobra
    const depois = tecidosComSaldo([{ ...rolo("b", 3.2, "2026-01-02"), weightKg: 15 }, rolo("c", 15, "2025-12-01")]);
    expect(depois[0].cores[0].rolos[0].id).toBe("b");
    expect(kgDosRolos(depois[0].cores[0], 1)).toBe(3.2);
  });

  it("sem sobra nada muda", () => {
    expect(kgComSobra(30, 0)).toBe(30);
  });

  it("sobra negativa, igual ou maior que o que saiu não é sobra", () => {
    expect(kgComSobra(30, 30)).toBeNull();
    expect(kgComSobra(30, 31)).toBeNull();
    expect(kgComSobra(30, -1)).toBeNull();
    expect(kgComSobra(30, NaN)).toBeNull();
    expect(kgComSobra(0, 0)).toBeNull();
  });

  it("não deixa resto de conta: 0,1 + 0,2 − 0,3", () => {
    expect(kgComSobra(0.1 + 0.2, 0.3)).toBeNull();
    expect(kgComSobra(15.99, 0.004)).toBe(15.986);
  });
});
