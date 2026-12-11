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

/** A partir de quantos dias ÚTEIS pago e parado a linha fica âmbar / vermelha. */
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
 * Quantos DIAS ÚTEIS (segunda a sexta) existem depois de `de` até `ate`,
 * inclusive — o dia de partida não conta. Sexta → segunda é 1; sábado →
 * segunda é 1; sábado → domingo é 0. Feriado conta como dia útil (limite
 * dito: é a régua de segunda a sexta, não o calendário de feriados).
 */
function diasUteisEntre(de: string, ate: string): number {
  const total = diasEntre(de, ate);
  if (total <= 0) return 0;
  const semanas = Math.floor(total / 7);
  let uteis = semanas * 5;
  // O que sobra depois das semanas cheias: anda dia a dia (no máximo 6).
  const inicio = Date.parse(`${de}T12:00:00Z`) + semanas * 7 * MS_DO_DIA;
  for (let i = 1; i <= total - semanas * 7; i++) {
    const diaDaSemana = new Date(inicio + i * MS_DO_DIA).getUTCDay();
    if (diaDaSemana !== 0 && diaDaSemana !== 6) uteis++;
  }
  return uteis;
}

function diaDoPagamento(pagoEm: Date | string | null): string | null {
  if (!pagoEm) return null;
  const d = new Date(pagoEm);
  return Number.isNaN(d.getTime()) ? null : diaSP(d);
}

/**
 * Há quantos DIAS ÚTEIS o pedido está pago e parado — segunda a sexta, no
 * calendário de São Paulo (pedido do dono, 10/12/2026: em dias corridos o
 * pedido pago na sexta amanhecia vermelho na segunda, toda semana, e cor
 * que acende sempre é cor que ninguém mais olha). Pago ontem às 23h é "há
 * 1 dia útil" hoje às 8h; pago na sexta é "há 1 dia útil" na segunda.
 * Sem data de pagamento (pedido antigo) não há o que contar: null.
 */
export function diasEsperando(pagoEm: Date | string | null, agora: Date = new Date()): number | null {
  const dia = diaDoPagamento(pagoEm);
  if (!dia) return null;
  return diasUteisEntre(dia, diaSP(agora));
}

/** O pagamento caiu no dia de HOJE (São Paulo)? Só aí a tela diz "pago hoje". */
export function pagoHoje(pagoEm: Date | string | null, agora: Date = new Date()): boolean {
  const dia = diaDoPagamento(pagoEm);
  return dia !== null && dia >= diaSP(agora);
}

export type NivelDaEspera = "ok" | "atencao" | "alerta";

export function nivelDaEspera(dias: number | null): NivelDaEspera {
  if (dias === null || dias < DIAS_DE_ATENCAO) return "ok";
  return dias >= DIAS_DE_ALERTA ? "alerta" : "atencao";
}

/**
 * `hoje` = o pagamento é do dia de hoje. Zero dias úteis SEM ser hoje é o
 * pedido pago na sexta visto no sábado, ou pago no fim de semana: dizer
 * "pago hoje" ali seria mentira.
 */
export function textoDaEspera(dias: number | null, hoje = true): string | null {
  if (dias === null) return null;
  if (dias === 0) return hoje ? "pago hoje" : "pago há menos de 1 dia útil";
  return dias === 1 ? "esperando há 1 dia útil" : `esperando há ${dias} dias úteis`;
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

/**
 * AS VISÕES DA TELA DE SEPARAÇÃO (RN-115): os cartões do topo são o filtro.
 * Cada um responde uma pergunta da expedição, e a conta do cartão é a MESMA
 * da lista que ele abre (uma função para os dois — número que diz 3 e lista
 * que abre 2 é o defeito que a casa já pagou caro).
 *   • separar    — pago, na loja, ainda não separado
 *   • aguardando — já separado, ainda na loja (falta despachar)
 *   • producao   — na loja, com peça passada para a produção
 *                  (RN-116); o que SÓ espera a produção sai de "separar"
 *   • hoje       — na loja com a previsão para hoje ou já vencida
 *   • parados    — na loja, pago há 2 dias úteis ou mais
 *   • enviados   — separado e já SAIU de verdade (a conferência dos últimos
 *                  dias). O separado que foi cancelado ou voltou a orçamento
 *                  não está na loja e também não saiu: não entra em visão
 *                  nenhuma — chamá-lo de "enviado" seria mentira
 */
export const VISOES = ["separar", "producao", "aguardando", "hoje", "parados", "enviados"] as const;
export type Visao = (typeof VISOES)[number];

export type LinhaParaVisao = {
  pagoEm: Date | string | null;
  separadoEm: Date | string | null;
  naLoja: boolean;
  /** enviado, entregue ou entregue a receber — NÃO é o avesso de `naLoja` */
  saiu: boolean;
  previsaoEnvio: string | null;
  /** RN-116 — peças passadas para a produção: quantas, e se só falta ela */
  producao?: { total: number; soFaltaEla: boolean; prontas?: number } | null;
};

export function pertenceAVisao(l: LinhaParaVisao, visao: Visao, agora: Date = new Date()): boolean {
  switch (visao) {
    case "separar":
      // o pedido que SÓ espera a produção não tem o que separar agora (RN-116)
      return l.naLoja && !l.separadoEm && !l.producao?.soFaltaEla;
    case "producao":
      // tem peça na produção — inclusive o que ainda tem outras peças para separar
      // (o separado antes e aberto de novo também: a peça passada ali não pode sumir)
      return l.naLoja && (l.producao?.total ?? 0) > 0;
    case "aguardando":
      return l.naLoja && Boolean(l.separadoEm);
    case "hoje": {
      const s = situacaoDaPrevisao(l.previsaoEnvio, agora);
      return l.naLoja && (s === "hoje" || s === "vencida");
    }
    case "parados":
      return l.naLoja && nivelDaEspera(diasEsperando(l.pagoEm, agora)) !== "ok";
    case "enviados":
      return l.saiu;
  }
}

export function contarVisoes(linhas: LinhaParaVisao[], agora: Date = new Date()): Record<Visao, number> {
  const conta = { separar: 0, producao: 0, aguardando: 0, hoje: 0, parados: 0, enviados: 0 };
  for (const l of linhas) for (const v of VISOES) if (pertenceAVisao(l, v, agora)) conta[v]++;
  return conta;
}

/**
 * AS PEÇAS QUE A PRODUÇÃO PRECISA FAZER, somadas (RN-116): a mesma peça em
 * três pedidos é UMA linha com o total e os pedidos a que pertence — é o que
 * a confecção lê. A folha impressa e a TV usam a mesma função.
 *
 * `quantidade` é o que AINDA FALTA fazer; a que já ficou pronta (RN-117)
 * sai dessa conta e vai em `prontas` — a confecção não refaz o que entregou.
 * A peça só com prontas continua na lista (é onde a expedição desfaz o aviso).
 */
export type PedidoDaPeca = { id: string; numero: string; cliente: string; quantidade: number; pronta: number };
export type PecaSomada = {
  chave: string;
  rotulo: string;
  detalhe: string;
  /** ainda por fazer */
  quantidade: number;
  /** prontas, esperando a conferência no pedido */
  prontas: number;
  pedidos: PedidoDaPeca[];
};
export function somarParaProducao(linhas: {
    id: string;
    numero: string;
    cliente: string;
    producao: { pecas: { variantId: string; rotulo: string; detalhe: string; quantidade: number; pronta?: number }[] } | null;
  }[]): PecaSomada[] {
  const porPeca = new Map<string, PecaSomada>();
  for (const l of linhas) {
    for (const p of l.producao?.pecas ?? []) {
      const atual = porPeca.get(p.variantId) ?? { chave: p.variantId, rotulo: p.rotulo, detalhe: p.detalhe, quantidade: 0, prontas: 0, pedidos: [] };
      const pronta = Math.max(0, Math.min(p.quantidade, p.pronta ?? 0));
      atual.quantidade += p.quantidade - pronta;
      atual.prontas += pronta;
      atual.pedidos.push({ id: l.id, numero: l.numero, cliente: l.cliente, quantidade: p.quantidade, pronta });
      porPeca.set(p.variantId, atual);
    }
  }
  return [...porPeca.values()].sort((a, b) => `${a.rotulo} ${a.detalhe}`.localeCompare(`${b.rotulo} ${b.detalhe}`, "pt-BR"));
}
