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
};

export type CorDoTecido = {
  /** chave do par tecido × cor */
  chave: string;
  color: string;
  /** a soma do que resta em todos os rolos desta cor */
  remainingKg: number;
  /** do mais antigo para o mais novo */
  rolos: RoloComSaldo[];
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
      c = { chave, color: r.color.trim(), remainingKg: 0, rolos: [] };
      t.cores.push(c);
    }
    c.rolos.push(r);
  }
  const lista = [...tecidos.values()];
  for (const t of lista) {
    for (const c of t.cores) {
      c.rolos.sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt) || a.id.localeCompare(b.id));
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
  return `Sai de ${r.rolos.length} rolos, do mais antigo para o mais novo: ${partes.join(" + ")}.`;
}

export const kgBR = (kg: number) =>
  kg.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
