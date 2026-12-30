/**
 * NO CORTE SE ESCOLHE O TECIDO E A COR, NÃO O ROLO (RN-123).
 *
 * O estoque de tecido mora em rolos (cada nota fiscal traz os seus, com o
 * peso e o preço daquele lote), mas quem corta pensa "Viva Light, Vinho" —
 * o peso de cada rolo muda a cada compra e não identifica nada. Aqui os
 * rolos com saldo viram uma lista de TECIDO × COR, e os quilos do corte são
 * repartidos nos rolos do MAIS ANTIGO para o mais novo.
 *
 * Arquivo puro: a tela de Cortes o importa.
 */

export type RoloComSaldo = {
  id: string;
  fabricId: string;
  fabricName: string;
  color: string;
  remainingKg: number;
  yieldMPerKg: number;
  widthM: number;
  pricePerKg: number;
  /** quando chegou (ISO) — o mais antigo sai primeiro */
  arrivedAt: string;
  /** lote/nota do rolo ("NF 555841"), para dizer de onde o corte sai */
  lotCode?: string | null;
  /** peso com que o rolo chegou — menos que isso em saldo = rolo já começado */
  weightKg?: number;
};

export type CorDoTecido = {
  /** chave do par tecido × cor */
  chave: string;
  color: string;
  /** a soma do que resta em todos os rolos desta cor */
  remainingKg: number;
  /** o já começado primeiro; depois, do mais antigo para o mais novo */
  rolos: RoloComSaldo[];
  /** quantos destes rolos já foram começados em outro corte */
  comecados: number;
};

export type TecidoComSaldo = {
  fabricId: string;
  fabricName: string;
  yieldMPerKg: number;
  widthM: number;
  cores: CorDoTecido[];
};

/** acento, caixa e espaço não fazem duas cores: "Vinho" e "vinho " são uma */
const igual = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

export const chaveDoPar = (fabricId: string, color: string) => `${fabricId}|${igual(color)}`;

const milesimos = (kg: number) => Math.round(kg * 1000);

/** rolo de que já saiu tecido: o que resta é menos do que chegou */
export const jaComecado = (r: Pick<RoloComSaldo, "remainingKg" | "weightKg">) =>
  r.weightKg != null && milesimos(r.remainingKg) < milesimos(r.weightKg);

/** Os rolos com saldo, agrupados por tecido e, dentro dele, por cor. */
export function tecidosComSaldo(rolos: RoloComSaldo[]): TecidoComSaldo[] {
  const tecidos = new Map<string, TecidoComSaldo>();
  for (const r of rolos) {
    // menos de 1 grama é resto de conta (0,1 + 0,2 − 0,3 não dá zero exato),
    // não tecido: a cor não pode aparecer com "0,00 kg" (achado da revisão)
    if (!(milesimos(r.remainingKg) > 0)) continue;
    let t = tecidos.get(r.fabricId);
    if (!t) {
      t = {
        fabricId: r.fabricId,
        fabricName: r.fabricName,
        yieldMPerKg: r.yieldMPerKg,
        widthM: r.widthM,
        cores: [],
      };
      tecidos.set(r.fabricId, t);
    }
    const chave = chaveDoPar(r.fabricId, r.color);
    let c = t.cores.find((x) => x.chave === chave);
    if (!c) {
      c = { chave, color: r.color.trim(), remainingKg: 0, rolos: [], comecados: 0 };
      t.cores.push(c);
    }
    c.rolos.push(r);
  }
  const lista = [...tecidos.values()];
  for (const t of lista) {
    for (const c of t.cores) {
      // o rolo já começado sai primeiro (é o que está aberto na prateleira);
      // depois, o mais antigo
      c.rolos.sort(
        (a, b) =>
          Number(jaComecado(b)) - Number(jaComecado(a)) ||
          a.arrivedAt.localeCompare(b.arrivedAt) ||
          a.id.localeCompare(b.id)
      );
      c.comecados = c.rolos.filter(jaComecado).length;
      c.remainingKg = c.rolos.reduce((a, r) => a + milesimos(r.remainingKg), 0) / 1000;
    }
    t.cores.sort((a, b) => a.color.localeCompare(b.color, "pt-BR"));
  }
  return lista.sort((a, b) => a.fabricName.localeCompare(b.fabricName, "pt-BR"));
}

export type Reparticao =
  | { ok: true; rolos: { rollId: string; kg: number }[] }
  | { ok: false; disponivel: number };

/**
 * Reparte os quilos do corte nos rolos daquela cor, do mais antigo para o
 * mais novo. A conta é em milésimos de quilo (gramas) para a soma fechar
 * exata com o que foi pedido. Pediu mais do que há: não reparte, e diz
 * quanto há.
 */
export function repartirNosRolos(rolos: RoloComSaldo[], kg: number): Reparticao {
  const total = rolos.reduce((a, r) => a + milesimos(r.remainingKg), 0);
  let falta = milesimos(kg);
  if (!(falta > 0) || falta > total) return { ok: false, disponivel: total / 1000 };
  const partes: { rollId: string; kg: number }[] = [];
  for (const r of rolos) {
    if (falta <= 0) break;
    const tira = Math.min(falta, milesimos(r.remainingKg));
    if (tira <= 0) continue;
    partes.push({ rollId: r.id, kg: tira / 1000 });
    falta -= tira;
  }
  return { ok: true, rolos: partes };
}

/**
 * As linhas da janela (tecido, cor, quilos) viram a lista de rolos que a
 * porta do corte recebe. A mesma cor em duas linhas é SOMADA antes de
 * repartir (a porta recusa o mesmo rolo duas vezes). Linha sem quilos é
 * ignorada; a primeira que não cabe para tudo e diz qual.
 */
export function rolosDoCorte(
  tecidos: TecidoComSaldo[],
  linhas: { fabricId: string; color: string; kg: number }[]
):
  | { ok: true; rolos: { rollId: string; kg: number }[] }
  | { ok: false; frase: string } {
  const pedidos = new Map<string, number>();
  for (const l of linhas) {
    if (!(l.kg > 0)) continue;
    const chave = chaveDoPar(l.fabricId, l.color);
    pedidos.set(chave, (pedidos.get(chave) ?? 0) + milesimos(l.kg));
  }
  const rolos: { rollId: string; kg: number }[] = [];
  for (const [chave, mil] of pedidos) {
    const tecido = tecidos.find((t) => t.cores.some((c) => c.chave === chave));
    const cor = tecido?.cores.find((c) => c.chave === chave);
    if (!tecido || !cor) return { ok: false, frase: "Escolha o tecido e a cor de cada linha." };
    const r = repartirNosRolos(cor.rolos, mil / 1000);
    if (!r.ok)
      return {
        ok: false,
        frase: `${tecido.fabricName} — ${cor.color}: há ${kgBR(r.disponivel)} kg em estoque e o corte pede ${kgBR(mil / 1000)} kg.`,
      };
    rolos.push(...r.rolos);
  }
  return { ok: true, rolos };
}

/**
 * NA MESA SE CONTA EM ROLOS, NÃO EM QUILOS (RN-124): "usei 2 rolos de
 * vermelho", ou "1 rolo e meio". Vira quilos pela mesma fila da repartição:
 * os rolos inteiros dão tudo o que têm, e a fração é do rolo seguinte. Mais
 * rolos do que há, ou número que não é número: nulo.
 */
export function kgDosRolos(cor: CorDoTecido, quantos: number): number | null {
  if (!(quantos > 0) || quantos > cor.rolos.length + 1e-9) return null;
  const inteiros = Math.min(cor.rolos.length, Math.floor(quantos + 1e-9));
  const fracao = Math.max(0, quantos - inteiros);
  let mil = 0;
  for (let i = 0; i < inteiros; i++) mil += milesimos(cor.rolos[i].remainingKg);
  if (fracao > 1e-9 && cor.rolos[inteiros]) mil += Math.round(milesimos(cor.rolos[inteiros].remainingKg) * fracao);
  return mil > 0 ? mil / 1000 : null;
}

/**
 * A SOBRA PESADA VOLTA PARA O ESTOQUE (RN-125): "usei 2 rolos e sobraram
 * 3,2 kg". O corte baixa os quilos dos rolos MENOS a sobra, pela mesma fila
 * da repartição — então a sobra fica no último rolo aberto, que passa a ser
 * "já começado" e sai primeiro no corte seguinte. Sobra em branco ou zero
 * não muda nada; sobra negativa, ou igual/maior que o que saiu, não é sobra
 * (nada teria sido cortado) e devolve null para a tela dizer.
 */
export function kgComSobra(kgTirado: number, sobrouKg: number): number | null {
  if (!(kgTirado > 0)) return null;
  if (!Number.isFinite(sobrouKg) || sobrouKg < 0) return null;
  const mil = milesimos(kgTirado) - milesimos(sobrouKg);
  return mil > 0 ? mil / 1000 : null;
}

/**
 * Os quilos de uma linha da nota divididos em N rolos IGUAIS: cada um em
 * gramas inteiros, e o ÚLTIMO leva o que falta para fechar no número da
 * nota — que pode ter 4 casas, e não é arredondado (achado da revisão: um
 * rolo só grava os quilos exatos, senão quilos × valor do quilo deixava de
 * fechar com o total da nota).
 */
export function partesIguais(kg: number, partes: number): number[] {
  const n = Math.max(1, Math.floor(partes));
  if (n === 1) return [kg];
  const cada = Math.floor((kg * 1000) / n + 1e-6) / 1000;
  const ultimo = Math.round((kg - cada * (n - 1)) * 1e6) / 1e6;
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? ultimo : cada));
}

/** teto de rolos em que uma linha da nota (ou um rolo) pode ser dividida */
export const TETO_DE_PARTES = 40;

/** teto de rolos que a porta do corte recebe de uma vez */
export const TETO_DE_ROLOS = 60;

/**
 * DE ONDE O CORTE SAI, dito na tela quando os quilos passam por mais de um
 * rolo da cor (achado da revisão): dois lotes da mesma cor podem ter tons
 * diferentes, e quem corta precisa saber que o sistema vai baixar dos dois.
 */
export function deOndeSai(cor: CorDoTecido, kg: number): string | null {
  const r = repartirNosRolos(cor.rolos, kg);
  if (!r.ok || r.rolos.length < 2) return null;
  const partes = r.rolos.map((p) => {
    const rolo = cor.rolos.find((x) => x.id === p.rollId);
    return `${kgBR(p.kg)} kg do ${rolo?.lotCode?.trim() || "rolo sem lote"}`;
  });
  return `Sai de ${r.rolos.length} rolos, nesta ordem: ${partes.join(" + ")}.`;
}

export const kgBR = (kg: number) =>
  kg.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
