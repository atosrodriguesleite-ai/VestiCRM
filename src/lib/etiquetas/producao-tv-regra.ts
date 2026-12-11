/**
 * A PRODUÇÃO NA TV (RN-117) — regra pura, sem banco: o que a tela da parede
 * mostra e em que ordem. A produção NÃO usa o sistema (decisão do dono,
 * 11/12/2026): ela só olha esta tela, que se atualiza sozinha. Quem avisa
 * que a peça ficou pronta é a expedição, na tela de Separação.
 *
 * A TV não faz conta própria: as peças vêm da MESMA leitura da fila
 * (`producaoDoPedido`) e a urgência é a régua da expedição (RN-115: dias
 * úteis pago e parado, previsão de envio).
 */

import { diasEsperando, nivelDaEspera, situacaoDaPrevisao, type NivelDaEspera } from "./expedicao-regra";

export type PedidoNaTv = {
  id: string;
  numero: string;
  pagoEm: string | null;
  previsaoEnvio: string | null;
  producao: { pecas: { variantId: string; rotulo: string; detalhe: string; quantidade: number; pronta: number; desde: string | null }[] } | null;
};

export type PecaDaTv = {
  chave: string;
  modelo: string;
  cor: string;
  tamanho: string;
  /** quantas FALTA fazer (a que já voltou pronta não conta) */
  quantidade: number;
  pedidos: { numero: string; quantidade: number }[];
  /** o pedido que espera há mais tempo: dias úteis pago e parado */
  dias: number | null;
  nivel: NivelDaEspera;
  /** a previsão de envio mais apertada entre os pedidos: já venceu, é hoje, ou nada a dizer */
  sai: "vencida" | "hoje" | null;
  /** desde quando a peça está na lista (a mais antiga) */
  desde: string | null;
};

export type PlacarDaProducao = { pecas: number; modelos: number; pedidos: number; urgentes: number; prontas: number; maisAntigo: number | null };

/** Tem cara de TAMANHO? (PP, M, GG, XGG, G1, 38, 38/40, Único, U) */
const CARA_DE_TAMANHO = /^(p{1,3}|m|g{1,4}|x{1,4}g{1,3}|eg{1,3}|g\d|\d{1,3}([/-]\d{1,3})?|[uú]nico|u|tu)$/i;

/**
 * "Azul Marinho · G" → cor e tamanho (o tamanho é o ÚLTIMO pedaço). O
 * detalhe com UM pedaço só (a peça cadastrada sem cor, ou sem tamanho) vai
 * para o quadrado do tamanho apenas se tiver cara de tamanho — "Dourado"
 * sozinho é cor, não tamanho (achado da revisão).
 */
export function corETamanho(detalhe: string): { cor: string; tamanho: string } {
  const partes = detalhe.split(" · ").map((p) => p.trim()).filter(Boolean);
  if (partes.length === 0) return { cor: "", tamanho: "" };
  if (partes.length === 1) return CARA_DE_TAMANHO.test(partes[0]) ? { cor: "", tamanho: partes[0] } : { cor: partes[0], tamanho: "" };
  return { cor: partes.slice(0, -1).join(" · "), tamanho: partes[partes.length - 1] };
}

const PESO_DO_NIVEL: Record<NivelDaEspera, number> = { alerta: 2, atencao: 1, ok: 0 };
const PESO_DA_SAIDA = { vencida: 2, hoje: 1 } as const;

/** O que tem pressa vem primeiro: previsão vencida ou de hoje, depois o pago há mais tempo. */
function urgente(p: PecaDaTv): boolean {
  return p.nivel === "alerta" || p.sai !== null;
}

export function montarProducaoDaTv(pedidos: PedidoNaTv[], agora: Date = new Date()): { pecas: PecaDaTv[]; placar: PlacarDaProducao } {
  const porPeca = new Map<string, PecaDaTv>();
  const esperando = new Set<string>();
  let prontas = 0;
  for (const o of pedidos) {
    const dias = diasEsperando(o.pagoEm, agora);
    const situacao = situacaoDaPrevisao(o.previsaoEnvio, agora);
    const sai = situacao === "vencida" || situacao === "hoje" ? situacao : null;
    for (const p of o.producao?.pecas ?? []) {
      const pronta = Math.max(0, Math.min(p.quantidade, p.pronta));
      prontas += pronta;
      const falta = p.quantidade - pronta;
      if (falta <= 0) continue;
      esperando.add(o.id);
      const { cor, tamanho } = corETamanho(p.detalhe);
      const atual: PecaDaTv = porPeca.get(p.variantId) ?? {
        chave: p.variantId,
        modelo: p.rotulo,
        cor,
        tamanho,
        quantidade: 0,
        pedidos: [],
        dias: null,
        nivel: "ok",
        sai: null,
        desde: null,
      };
      atual.quantidade += falta;
      atual.pedidos.push({ numero: o.numero, quantidade: falta });
      if (dias !== null && (atual.dias === null || dias > atual.dias)) atual.dias = dias;
      if (sai && (!atual.sai || PESO_DA_SAIDA[sai] > PESO_DA_SAIDA[atual.sai])) atual.sai = sai;
      if (p.desde && (!atual.desde || p.desde < atual.desde)) atual.desde = p.desde;
      porPeca.set(p.variantId, atual);
    }
  }
  const pecas = [...porPeca.values()].map((p) => ({ ...p, nivel: nivelDaEspera(p.dias) }));
  pecas.sort(
    (a, b) =>
      (b.sai ? PESO_DA_SAIDA[b.sai] : 0) - (a.sai ? PESO_DA_SAIDA[a.sai] : 0) ||
      PESO_DO_NIVEL[b.nivel] - PESO_DO_NIVEL[a.nivel] ||
      (b.dias ?? -1) - (a.dias ?? -1) ||
      `${a.modelo} ${a.cor} ${a.tamanho}`.localeCompare(`${b.modelo} ${b.cor} ${b.tamanho}`, "pt-BR")
  );
  const comDias = pecas.map((p) => p.dias).filter((d): d is number => d !== null);
  return {
    pecas,
    placar: {
      pecas: pecas.reduce((s, p) => s + p.quantidade, 0),
      modelos: pecas.length,
      pedidos: esperando.size,
      urgentes: pecas.filter(urgente).reduce((s, p) => s + p.quantidade, 0),
      prontas,
      maisAntigo: comDias.length ? Math.max(...comDias) : null,
    },
  };
}

/** A etiqueta de pressa do cartão — null quando não há o que gritar. */
export function avisoDaPeca(p: Pick<PecaDaTv, "sai" | "nivel" | "dias">): { texto: string; tom: "alerta" | "atencao" } | null {
  if (p.sai === "vencida") return { texto: "ENVIO ATRASADO", tom: "alerta" };
  if (p.sai === "hoje") return { texto: "SAI HOJE", tom: "alerta" };
  if (p.nivel === "alerta") return { texto: `${p.dias} DIAS ESPERANDO`, tom: "alerta" };
  if (p.nivel === "atencao") return { texto: `${p.dias} DIAS ESPERANDO`, tom: "atencao" };
  return null;
}

/** "na lista há 3 h" — há quanto tempo a peça foi passada para a produção. */
export function tempoNaLista(desde: string | null, agora: Date = new Date()): string | null {
  if (!desde) return null;
  const ms = agora.getTime() - Date.parse(desde);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const min = Math.floor(ms / 60_000);
  if (min < 60) return min < 2 ? "entrou agora" : `na lista há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `na lista há ${h} h`;
  const d = Math.floor(h / 24);
  return `na lista há ${d} dia${d === 1 ? "" : "s"}`;
}

/** Quantas páginas a lista ocupa e qual fatia é a página pedida (a página fora do fim volta à primeira). */
export function paginaDaTv<T>(itens: T[], porPagina: number, pagina: number): { paginas: number; pagina: number; fatia: T[] } {
  const cabe = Math.max(1, Math.floor(porPagina));
  const paginas = Math.max(1, Math.ceil(itens.length / cabe));
  const atual = ((Math.floor(pagina) % paginas) + paginas) % paginas;
  return { paginas, pagina: atual, fatia: itens.slice(atual * cabe, atual * cabe + cabe) };
}

/** O que a TV diz quando o pedido falha — mantém o último número bom (régua da RN-088). */
export function avisoDaFalhaDaProducao(status: number | null): string {
  if (status === 401) return "a sessão venceu — entre de novo neste aparelho";
  if (status === 403 || status === 404) return "a Separação não está mais disponível para este acesso";
  return "sem conexão";
}

/** As peças que APARECERAM desde a última leitura (a TV acende o cartão novo). */
export function pecasNovas(antes: readonly string[] | null, agora: readonly string[]): string[] {
  if (!antes) return [];
  const vistas = new Set(antes);
  return agora.filter((k) => !vistas.has(k));
}
