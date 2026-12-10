/**
 * O PLANO DE ENVIO DA EXPEDIÇÃO (RN-115) — regra pura, sem banco: a MESMA
 * na tela de Separação, na folha impressa e na porta que grava.
 *
 * Três perguntas que a expedição faz olhando a fila:
 *   • há quanto tempo este pedido está PAGO e parado aqui?
 *   • quando ele deve sair? (a previsão, que a expedição decide)
 *   • por onde ele vai? (a transportadora, que a expedição decide)
 */

import { dataDoDia, diaSP } from "../dia";

/** A partir de quantos dias pago e parado a linha fica âmbar / vermelha. */
export const DIAS_DE_ATENCAO = 2;
export const DIAS_DE_ALERTA = 3;

/** Teto do nome da transportadora (cabe na coluna da folha impressa). */
export const TETO_DA_TRANSPORTADORA = 40;

/**
 * Sugestões do campo (o texto é LIVRE: a loja despacha por excursão, pelo
 * motoboy do bairro, pela transportadora da cliente — lista fechada aqui
 * obrigaria a escolher "Outro" justamente no caso mais comum).
 */
export const SUGESTOES_DE_TRANSPORTADORA = [
  "Correios PAC",
  "Correios SEDEX",
  "Jadlog",
  "Azul Cargo",
  "Loggi",
  "Transportadora da cliente",
  "Ônibus / excursão",
  "Motoboy",
  "Retirada na loja",
] as const;

const MS_DO_DIA = 24 * 60 * 60 * 1000;

/** Diferença em DIAS DE CALENDÁRIO entre dois dias "AAAA-MM-DD". */
function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / MS_DO_DIA);
}

/**
 * Há quantos dias o pedido está pago — em dias de CALENDÁRIO de São Paulo
 * (pago ontem às 23h é "há 1 dia" hoje às 8h: é assim que a pessoa conta).
 * Sem data de pagamento (pedido antigo) não há o que contar: null.
 */
export function diasEsperando(pagoEm: Date | string | null, agora: Date = new Date()): number | null {
  if (!pagoEm) return null;
  const d = new Date(pagoEm);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, diasEntre(diaSP(d), diaSP(agora)));
}

export type NivelDaEspera = "ok" | "atencao" | "alerta";

export function nivelDaEspera(dias: number | null): NivelDaEspera {
  if (dias === null || dias < DIAS_DE_ATENCAO) return "ok";
  return dias >= DIAS_DE_ALERTA ? "alerta" : "atencao";
}

export function textoDaEspera(dias: number | null): string | null {
  if (dias === null) return null;
  if (dias === 0) return "pago hoje";
  return dias === 1 ? "esperando há 1 dia" : `esperando há ${dias} dias`;
}

export type SituacaoDaPrevisao = "vencida" | "hoje" | "no-prazo";

/**
 * A previsão de envio (dia "AAAA-MM-DD") contra o dia de hoje em SP. Só faz
 * sentido para pedido que AINDA está na loja — quem chama decide isso.
 */
export function situacaoDaPrevisao(previsao: string | null, agora: Date = new Date()): SituacaoDaPrevisao | null {
  if (!previsao) return null;
  const hoje = diaSP(agora);
  if (previsao < hoje) return "vencida";
  return previsao === hoje ? "hoje" : "no-prazo";
}

/** "2026-12-12" → "12/12" (ou "12/12/2027" quando o ano não é o de agora). */
export function diaParaTela(dia: string, agora: Date = new Date()): string {
  const [ano, mes, d] = dia.split("-");
  return ano === diaSP(agora).slice(0, 4) ? `${d}/${mes}` : `${d}/${mes}/${ano}`;
}

/** O dia ("AAAA-MM-DD") de uma previsão gravada (meio-dia UTC, RN-030). */
export function diaDaPrevisao(gravada: Date | null): string | null {
  return gravada ? gravada.toISOString().slice(0, 10) : null;
}

export type LeituraDaPrevisao = { ok: true; data: Date | null; dia: string | null } | { ok: false; erro: string };

/**
 * LER a previsão que a tela mandou. Vazio/null TIRA a previsão. Recusado
 * (só para data NOVA — a já gravada passa como está):
 * dia que não existe, dia que já passou (previsão é para a frente — corrigir
 * o passado não ajuda ninguém a enviar) e mais de um ano adiante (dedo
 * errado no ano).
 */
export function lerPrevisaoDeEnvio(texto: string | null, agora: Date = new Date(), jaGravada: string | null = null): LeituraDaPrevisao {
  const t = (texto ?? "").trim();
  if (!t) return { ok: true, data: null, dia: null };
  const data = dataDoDia(t);
  if (!data) return { ok: false, erro: "Essa data não existe. Confira o dia e o mês." };
  // a previsão que JÁ ESTÁ gravada volta como veio, mesmo vencida: quem só
  // está trocando a transportadora de um pedido atrasado não pode ser
  // barrado pela data antiga (achado da revisão)
  if (t === jaGravada) return { ok: true, data, dia: t };
  const hoje = diaSP(agora);
  if (t < hoje) return { ok: false, erro: "A previsão de envio não pode ser um dia que já passou." };
  if (diasEntre(hoje, t) > 366) return { ok: false, erro: "A previsão está a mais de um ano. Confira o ano." };
  return { ok: true, data, dia: t };
}

export type LeituraDaTransportadora = { ok: true; nome: string | null } | { ok: false; erro: string };

/** LER a transportadora: espaços arrumados, sem caractere invisível, com teto. Vazio TIRA. */
export function lerTransportadora(texto: string | null): LeituraDaTransportadora {
  const t = (texto ?? "")
    .replace(new RegExp("[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028\\u2029\\ufeff]", "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return { ok: true, nome: null };
  if (t.length > TETO_DA_TRANSPORTADORA) {
    return { ok: false, erro: `O nome da transportadora pode ter até ${TETO_DA_TRANSPORTADORA} letras.` };
  }
  return { ok: true, nome: t };
}

/** "Caruaru/PE", "PE" ou null — o destino numa linha curta. */
export function destinoCurto(cidade: string | null, uf: string | null): string | null {
  const c = cidade?.trim();
  const u = uf?.trim();
  if (c && u) return `${c}/${u}`;
  return c || u || null;
}

/**
 * A frase que vai para o HISTÓRICO do pedido quando o plano muda — só o que
 * mudou, com o antes quando havia. Nada mudou → null (não grava nem registra).
 */
export function fraseDaMudanca(
  antes: { previsao: string | null; transportadora: string | null },
  depois: { previsao: string | null; transportadora: string | null },
  quem: string,
  agora: Date = new Date()
): string | null {
  const partes: string[] = [];
  if (antes.previsao !== depois.previsao) {
    partes.push(
      depois.previsao
        ? `previsão de envio ${diaParaTela(depois.previsao, agora)}${antes.previsao ? ` (era ${diaParaTela(antes.previsao, agora)})` : ""}`
        : `previsão de envio retirada (era ${diaParaTela(antes.previsao!, agora)})`
    );
  }
  if (antes.transportadora !== depois.transportadora) {
    partes.push(
      depois.transportadora
        ? `transportadora ${depois.transportadora}${antes.transportadora ? ` (era ${antes.transportadora})` : ""}`
        : `transportadora retirada (era ${antes.transportadora})`
    );
  }
  if (partes.length === 0) return null;
  return `Expedição — ${partes.join("; ")}, por ${quem}`;
}
