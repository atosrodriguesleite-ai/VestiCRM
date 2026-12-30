/**
 * O ENFESTO COMO ELE É NA MESA (RN-124).
 *
 * Empilham-se FOLHAS de várias cores (preto 7, vermelho 5) e corta-se por
 * cima um RISCO com vários modelos — Baby Look P, Baby Look GG, Alça M —, e
 * o mesmo modelo pode aparecer duas ou três vezes no risco. Cada folha dá
 * uma peça de cada vez que o modelo aparece:
 *
 *     peças do modelo naquela cor = folhas da cor × vezes no risco
 *
 * Arquivo puro: a janela de Novo corte e os testes fazem a MESMA conta.
 */

export type CorDoEnfesto = { color: string; folhas: number };
export type ModeloDoRisco = { name: string; size: string; vezes: number };

export type PecaCortada = { name: string; size: string | null; color: string; pieces: number };

export type GradeDoEnfesto = {
  /** uma linha por modelo × tamanho × cor, pronta para a costura */
  itens: PecaCortada[];
  /** os modelos, com as vezes somadas (o mesmo modelo em duas linhas é um) */
  modelos: { name: string; size: string | null; vezes: number; pecas: number }[];
  /** as cores, com as folhas somadas */
  cores: { color: string; folhas: number; pecas: number }[];
  folhas: number;
  /** quantas peças saem de UMA folha (a soma das vezes) */
  pecasPorFolha: number;
  pecas: number;
};

const igual = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const inteiro = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const arruma = (s: string) => s.replace(/\s+/g, " ").trim();

/** A grade inteira do corte: o que sai de cada modelo em cada cor. */
export function gradeDoEnfesto(cores: CorDoEnfesto[], modelos: ModeloDoRisco[]): GradeDoEnfesto {
  const porCor = new Map<string, { color: string; folhas: number }>();
  for (const c of cores) {
    const folhas = inteiro(c.folhas);
    if (!arruma(c.color) || folhas === 0) continue;
    const k = igual(c.color);
    const tem = porCor.get(k);
    if (tem) tem.folhas += folhas;
    else porCor.set(k, { color: arruma(c.color), folhas });
  }
  const porModelo = new Map<string, { name: string; size: string | null; vezes: number }>();
  for (const m of modelos) {
    const vezes = inteiro(m.vezes);
    if (!arruma(m.name) || vezes === 0) continue;
    const k = `${igual(m.name)}|${igual(m.size)}`;
    const tem = porModelo.get(k);
    if (tem) tem.vezes += vezes;
    else porModelo.set(k, { name: arruma(m.name), size: arruma(m.size) || null, vezes });
  }
  const listaCores = [...porCor.values()];
  const listaModelos = [...porModelo.values()];
  const folhas = listaCores.reduce((a, c) => a + c.folhas, 0);
  const pecasPorFolha = listaModelos.reduce((a, m) => a + m.vezes, 0);
  const itens: PecaCortada[] = [];
  for (const m of listaModelos)
    for (const c of listaCores)
      itens.push({ name: m.name, size: m.size, color: c.color, pieces: c.folhas * m.vezes });
  return {
    itens,
    modelos: listaModelos.map((m) => ({ ...m, pecas: m.vezes * folhas })),
    cores: listaCores.map((c) => ({ ...c, pecas: c.folhas * pecasPorFolha })),
    folhas,
    pecasPorFolha,
    pecas: folhas * pecasPorFolha,
  };
}

/** "Baby Look P ×2 · Baby Look GG · Alça M" — o risco em uma linha */
export function riscoEmTexto(g: GradeDoEnfesto, teto = 120): string {
  const texto = g.modelos
    .map((m) => `${m.name}${m.size ? ` ${m.size}` : ""}${m.vezes > 1 ? ` ×${m.vezes}` : ""}`)
    .join(" · ");
  return texto.length > teto ? `${texto.slice(0, teto - 1)}…` : texto;
}

/** "Preto 7 · Vermelho 5 (12 folhas)" — as folhas em uma linha */
export function folhasEmTexto(g: GradeDoEnfesto): string {
  if (g.cores.length === 0) return "";
  return `${g.cores.map((c) => `${c.color} ${c.folhas}`).join(" · ")} (${g.folhas} ${g.folhas === 1 ? "folha" : "folhas"})`;
}
