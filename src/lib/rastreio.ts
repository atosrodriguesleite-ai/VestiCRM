import { randomBytes } from "node:crypto";
import { descartarSeparacaoAtiva, travarPedido } from "./etiquetas/separacao";
import { saiuDaFila } from "./etiquetas/separacao-regra";
import { db } from "./db";
import { meTracking, meTrackingLote } from "./melhorenvio";
import { orderNumber, PAID_ORDER_STATUSES } from "./orders";
import { atrasoDoEnvio, avisoDeAtraso, carimboDaPostagem, ondeAtrasado } from "./envios/painel";
import { sendToUser } from "./push";
import { platformUrl } from "./site";

/**
 * O PEDIDO ANDA SOZINHO ATÉ A PORTA DA CLIENTE (14/08/2026).
 *
 * Antes, quem comprava a etiqueta pelo sistema ainda tinha que voltar no
 * pedido e mudar o status à mão: postou → "Enviado", chegou → "Entregue".
 * Ninguém faz isso no meio do dia, e o painel de Pedidos virava ficção.
 *
 * Aqui o rastreio da transportadora vira status do pedido:
 *   postado  → ENVIADO      chegou → ENTREGUE
 *
 * DUAS TRAVAS DE OURO (mexe com dinheiro e estoque):
 *  1. só faz andar pedido que JÁ ESTÁ PAGO (PAGO/EM_PRODUCAO/SEPARACAO →
 *     ENVIADO → ENTREGUE). ENVIADO e ENTREGUE contam como faturamento: se a
 *     varredura empurrasse um orçamento não pago para "Enviado", a venda
 *     entrava no caixa sem ninguém ter pago e o estoque não baixava pelo
 *     caminho normal. Cancelado nunca é tocado;
 *  2. só anda para FRENTE. Nada volta.
 *
 * A varredura roda DE CARONA no tráfego (`atualizarRastreiosSeDevido`), sem
 * cron novo — o Vercel Hobby só permite 2 crons diários, e um terceiro
 * bloqueia todos os deploys em silêncio (regra do CLAUDE.md).
 */

/** Intervalo mínimo entre duas varreduras (trava global anti-corrida). */
const VARREDURA_INTERVALO_MS = 20 * 60_000;
/**
 * Quantos envios cada rodada consulta, e quantos vão em CADA chamada ao
 * Melhor Envio (a rota de rastreio recebe uma lista de envios da mesma loja).
 *
 * Relato do dono (30/12/2026): pacote postado ontem e o pedido ainda em
 * "Separação". A varredura perguntava UM envio por chamada, 40 por rodada:
 * 120 por hora para a plataforma INTEIRA, e cada envio só era revisto de 3 em
 * 3 horas — com as lojas crescendo, a fila passava disso e o "postado"
 * esperava a vez. Agora são até 200 por rodada (600/h), em chamadas de 20.
 */
const POR_RODADA = 200;
export const POR_CHAMADA = 20;
/** quantas chamadas ao Melhor Envio andam juntas */
const LOTE = 5;
/**
 * Relógio da rodada: passou disso, não começa consulta nova (o que sobrou não
 * é marcado e vai na frente na rodada seguinte). Quem dá a carona tem função
 * de 60 s ou mais, e cada chamada pode levar 15 s.
 */
const MS_ORCAMENTO_DA_RODADA = 35_000;
/**
 * Não reconsulta o mesmo envio antes disso. São DUAS réguas: a etiqueta que
 * ainda NÃO foi postada é a que faz o pedido sair de "Separação" para
 * "Enviado" — é revista a cada 40 min; o pacote já na estrada só muda quando
 * chega, e segue de 3 em 3 horas.
 */
const REVISITA_ANTES_DE_POSTAR_MS = 40 * 60_000;
const REVISITA_MS = 3 * 60 * 60_000;
const ANTES_DE_POSTAR = ["COMPRADO", "GERANDO", "ETIQUETA"];

/**
 * Quem está na hora de ser consultado de novo (pura, para o teste prender):
 * nunca consultado, antes de postar há 40 min, ou qualquer um há 3 h.
 */
export function ondeRevisitar(agora: Date) {
  return {
    OR: [
      { trackedAt: null },
      {
        meStatus: { in: ANTES_DE_POSTAR },
        trackedAt: { lt: new Date(agora.getTime() - REVISITA_ANTES_DE_POSTAR_MS) },
      },
      { trackedAt: { lt: new Date(agora.getTime() - REVISITA_MS) } },
    ],
  };
}

/**
 * Junta os envios da MESMA loja em chamadas de até `tamanho` (cada loja tem a
 * sua conta no Melhor Envio — envio de duas lojas nunca vai na mesma chamada,
 * RN-013), mantendo a ordem da fila.
 */
export function chamadasPorLoja<T extends { order: { companyId: string } }>(
  envios: T[],
  tamanho: number = POR_CHAMADA
): { companyId: string; envios: T[] }[] {
  const abertas = new Map<string, { companyId: string; envios: T[] }>();
  const chamadas: { companyId: string; envios: T[] }[] = [];
  for (const e of envios) {
    const companyId = e.order.companyId;
    let c = abertas.get(companyId);
    if (!c || c.envios.length >= tamanho) {
      c = { companyId, envios: [] };
      abertas.set(companyId, c);
      chamadas.push(c);
    }
    c.envios.push(e);
  }
  return chamadas;
}
/** Etiqueta comprada e nunca postada vira peso morto: sai da fila. */
const DESISTE_SEM_POSTAR_MS = 30 * 24 * 60 * 60_000;
/** Postado que nunca chega (extravio): a fila também aposenta. */
const DESISTE_EM_TRANSITO_MS = 60 * 24 * 60 * 60_000;

/** Situações em que o envio ainda pode mudar (as outras são ponto final). */
const EM_TRANSITO = ["COMPRADO", "GERANDO", "ETIQUETA", "POSTADO"];

/**
 * Quanto cada situação "avança" — o envio nunca REGRIDE. O Melhor Envio às
 * vezes responde "posted" depois de já ter dito "delivered"; sem esta régua a
 * cliente via a página voltar de "Entregue" para "A caminho", e o envio
 * reentrava na fila para sempre.
 */
const AVANCO: Record<string, number> = {
  COMPRADO: 1,
  GERANDO: 2,
  ETIQUETA: 3,
  POSTADO: 4,
  DEVOLVIDO: 5,
  ENTREGUE: 6,
};

/** Status cru do Melhor Envio → o nosso. Desconhecido = não mexe. */
export function statusDoRastreio(bruto: string | null | undefined): string | null {
  const s = (bruto ?? "").toLowerCase();
  if (s === "delivered") return "ENTREGUE";
  if (s === "posted") return "POSTADO";
  if (s === "cancelled" || s === "canceled") return "CANCELADO";
  // pacote que VOLTOU para a loja: não mexe no status do pedido (a decisão de
  // reenviar ou devolver o dinheiro é humana), mas precisa virar aviso —
  // antes sumia no "desconhecido" e a venda voltava sem ninguém saber
  if (s === "undelivered" || s === "returned" || s === "returning") return "DEVOLVIDO";
  return null;
}

/** A situação nova pode substituir a atual? (só para frente; cancelado à parte) */
export function podeAvancarEnvio(atual: string | null, nova: string | null): boolean {
  if (!nova || nova === atual) return false;
  const peso = (s: string | null) => (s ? (AVANCO[s] ?? 0) : 0);
  // etiqueta cancelada só vale enquanto a caixa não saiu
  if (nova === "CANCELADO") return peso(atual) < AVANCO.POSTADO;
  if (atual === "CANCELADO") return false;
  return peso(nova) > peso(atual);
}

/** Código do link público de rastreio (curto, sorteado, sem id do pedido). */
export function novoCodigoPublico(): string {
  return randomBytes(9).toString("base64url"); // 12 caracteres
}

/** Link que a cliente abre para acompanhar a entrega. */
export function linkDoRastreio(publicCode: string): string {
  return `${platformUrl()}/rastreio/${publicCode}`;
}

/**
 * O status do pedido que o rastreio pede — ou null quando não deve mexer.
 * É AQUI que moram as duas travas de ouro (paga e só para frente).
 */
export function statusDoPedidoPeloRastreio(
  statusAtual: string,
  situacaoDoEnvio: string | null
): "ENVIADO" | "ENTREGUE" | null {
  // pedido que ainda não é venda paga não anda sozinho (nem cancelado)
  if (!(PAID_ORDER_STATUSES as readonly string[]).includes(statusAtual)) return null;
  if (situacaoDoEnvio === "ENTREGUE" && statusAtual !== "ENTREGUE") return "ENTREGUE";
  if (
    situacaoDoEnvio === "POSTADO" &&
    // já entregue não volta para "enviado"
    statusAtual !== "ENTREGUE" &&
    statusAtual !== "ENVIADO"
  )
    return "ENVIADO";
  return null;
}

type EnvioParaAtualizar = {
  id: string;
  orderId: string;
  meStatus: string | null;
  trackingCode: string | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  publicCode: string | null;
  /** prazo prometido na cotação (dias úteis) e a previsão já carimbada (RN-102) */
  prazoDias?: number | null;
  previstoAte?: Date | null;
};

/**
 * Guarda o que a transportadora respondeu e faz o pedido andar. Nunca lança —
 * rastreio é reflexo do trabalho, jamais pedágio dele.
 *
 * Devolve o envio atualizado (ou o mesmo, quando nada mudou).
 */
export async function aplicarRastreio(args: {
  companyId: string;
  envio: EnvioParaAtualizar;
  tracking: {
    tracking: string | null;
    status: string | null;
    postedAt?: Date | null;
    deliveredAt?: Date | null;
  };
}): Promise<EnvioParaAtualizar> {
  const { companyId, envio, tracking } = args;
  try {
    const agora = new Date();
    const pedido = await db.order.findFirst({
      where: { id: envio.orderId, companyId },
      select: {
        id: true,
        number: true,
        status: true,
        sellerId: true,
        customer: { select: { name: true } },
      },
    });
    if (!pedido) return envio;
    const cancelado = pedido.status === "CANCELADO";

    const resposta = statusDoRastreio(tracking.status);
    // SÓ PARA FRENTE também na situação do envio: "delivered" e depois
    // "posted" (o ME oscila) fazia a página da cliente voltar de "Entregue"
    // para "A caminho" e o envio reentrava na fila para sempre.
    const situacao = podeAvancarEnvio(envio.meStatus, resposta) ? resposta : envio.meStatus;
    const codigoNovo =
      tracking.tracking && tracking.tracking !== envio.trackingCode
        ? tracking.tracking
        : null;
    const mudou = codigoNovo !== null || situacao !== envio.meStatus;
    // datas DA TRANSPORTADORA quando ela manda (a varredura passa de tempos em
    // tempos: carimbar a hora da consulta mostrava à cliente um dia errado).
    // Entrega sem postagem informada usa a própria entrega, nunca "agora":
    // senão a página mostrava "A caminho em 14/08" acima de "Entregue em 10/08".
    const entregou = tracking.deliveredAt ?? agora;
    const postou = tracking.postedAt ?? (situacao === "ENTREGUE" ? entregou : agora);

    const atualizado = await db.shipping.update({
      where: { id: envio.id },
      data: {
        trackedAt: agora, // marca a consulta mesmo quando nada mudou
        ...(codigoNovo ? { trackingCode: codigoNovo } : {}),
        ...(mudou ? { meStatus: situacao } : {}),
        // pedido CANCELADO não recebe marca de envio: a rota de cancelamento
        // limpa shippedAt/deliveredAt e a varredura regravava, fazendo a tela
        // exibir "Entregue em..." num pedido morto (revisão 14/08/2026)
        ...(situacao === "POSTADO" && !envio.shippedAt && !cancelado ? { shippedAt: postou } : {}),
        // na POSTAGEM nasce a previsão de entrega (RN-102), uma vez só — e
        // mesmo quando a saída já foi marcada à mão ("Enviado" na ficha),
        // caso em que a base é essa data; a régua de "atrasado" lê o carimbo
        ...(situacao === "POSTADO" && !cancelado ? carimboDaPostagem(envio, postou) : {}),
        ...(situacao === "ENTREGUE" && !envio.deliveredAt && !cancelado
          ? { deliveredAt: entregou, ...(envio.shippedAt ? {} : { shippedAt: postou }) }
          : {}),
      },
    });

    // A CAIXA CHEGOU NUM PEDIDO CANCELADO: o pedido não anda (e não deve),
    // mas alguém precisa saber — se o cancelamento devolveu as peças ao
    // estoque, a loja tem peça "em estoque" que está na casa da cliente, sem
    // cobrança. Antes isso passava em silêncio absoluto.
    if (cancelado && situacao === "ENTREGUE" && envio.meStatus !== "ENTREGUE") {
      await avisarPedido(companyId, pedido, {
        evento:
          "⚠️ A transportadora ENTREGOU um pedido CANCELADO. Confira o estoque (as peças podem ter voltado no sistema e estarem com a cliente) e a cobrança.",
        titulo: "⚠️ Pedido cancelado foi entregue",
        corpo: `${orderNumber(pedido.number)} · ${pedido.customer.name} — a caixa chegou na cliente. Confira estoque e cobrança.`,
        soGerencia: true,
      });
    }

    // PACOTE VOLTANDO PARA A LOJA: não mexe no status (reenviar ou devolver o
    // dinheiro é decisão humana), mas vira aviso — antes a venda voltava e
    // ninguém ficava sabendo.
    if (situacao === "DEVOLVIDO" && envio.meStatus !== "DEVOLVIDO") {
      await avisarPedido(companyId, pedido, {
        evento:
          "↩️ A transportadora informou DEVOLUÇÃO AO REMETENTE — o pacote está voltando para a loja. Combine com a cliente o reenvio ou o estorno.",
        titulo: "↩️ Pacote voltando para a loja",
        corpo: `${orderNumber(pedido.number)} · ${pedido.customer.name} — a entrega não aconteceu.`,
        soGerencia: false,
      });
    }

    // SEMPRE tenta fazer o pedido andar — não só quando o envio mudou de
    // situação. Envio que já estava POSTADO no banco (gravado antes desta
    // automação existir, ou pago depois de entregue) responde "posted" de
    // novo: se a chamada dependesse da mudança, esse pedido ficava parado em
    // PAGO para sempre. É idempotente (troca condicionada ao status atual).
    await fazerPedidoAndar(companyId, pedido, situacao);
    return atualizado;
  } catch {
    return envio;
  }
}

type PedidoDoRastreio = {
  id: string;
  number: number;
  status: string;
  sellerId: string | null;
  customer: { name: string };
};

/** Marcas estáveis no histórico — é por elas que a automação sabe que já fez. */
const MARCA_AUTO: Record<"ENVIADO" | "ENTREGUE", string> = {
  ENVIADO: '🚚 Status alterado para "Enviado" pelo rastreio',
  ENTREGUE: '📦 Status alterado para "Entregue" pelo rastreio',
};

/**
 * Aviso de rastreio: histórico do pedido + sino + push, para QUEM É DONO da
 * venda (ou gerência/admin quando o pedido não tem vendedora). Antes ia por
 * push para a loja inteira: toda vendedora recebia o nome da cliente das
 * outras e, ao tocar, caía numa página "não encontrada" (o `orderScope` já
 * barra pedido de colega) — e nada ficava no sino.
 */
/** a gerência ATIVA da loja (admin e gerente) — quem recebe o aviso sem dona */
async function gerenciaDaLoja(companyId: string): Promise<string[]> {
  return (
    await db.user.findMany({
      where: { companyId, role: { in: ["ADMIN", "MANAGER"] }, active: true },
      select: { id: true },
    })
  ).map((u) => u.id);
}

/**
 * Quem recebe o aviso de um pedido: a vendedora dona, se ainda estiver ATIVA
 * (a desativada tem um sino que ninguém lê — o aviso ia para lá e se perdia,
 * achado da revisão); senão, ou com `soGerencia`, a gerência da loja.
 */
async function destinosDoAviso(companyId: string, pedido: PedidoDoRastreio, soGerencia: boolean): Promise<string[]> {
  if (!soGerencia && pedido.sellerId) {
    const dona = await db.user.findFirst({
      where: { id: pedido.sellerId, companyId, active: true },
      select: { id: true },
    });
    if (dona) return [dona.id];
  }
  return gerenciaDaLoja(companyId);
}

async function avisarPedido(
  companyId: string,
  pedido: PedidoDoRastreio,
  aviso: { evento: string; titulo: string; corpo: string; soGerencia: boolean }
): Promise<void> {
  await db.orderEvent
    .create({ data: { orderId: pedido.id, type: "ENVIO", description: aviso.evento } })
    .catch(() => {});
  const destinos = await destinosDoAviso(companyId, pedido, aviso.soGerencia);
  if (destinos.length === 0) return;
  await db.notification
    .createMany({
      data: destinos.map((userId) => ({
        companyId,
        userId,
        type: "PEDIDO",
        title: aviso.titulo,
        body: aviso.corpo,
        orderId: pedido.id,
      })),
    })
    .catch(() => {});
  await Promise.allSettled(
    destinos.map((userId) =>
      sendToUser(userId, {
        title: aviso.titulo,
        body: aviso.corpo,
        url: `/pedidos/${pedido.id}`,
        tag: `rastreio-${pedido.id}-${aviso.titulo}`,
      })
    )
  );
}

/**
 * Postado → ENVIADO; entregue → ENTREGUE. Só para pedido já pago, só para
 * frente, e a troca é ATÔMICA (updateMany condicionado ao status que
 * autorizou a mudança): duas rodadas simultâneas não escrevem duas vezes.
 *
 * A DECISÃO HUMANA VENCE: cada transição é aplicada UMA VEZ por pedido. Se a
 * gerente puxar o pedido de volta (o pacote voltou, vai reenviar), a
 * automação não desmancha a correção dela na rodada seguinte — antes era uma
 * guerra de escrita que a máquina sempre ganhava (revisão 14/08/2026).
 */
async function fazerPedidoAndar(
  companyId: string,
  pedido: PedidoDoRastreio,
  situacao: string | null
): Promise<void> {
  const novo = statusDoPedidoPeloRastreio(pedido.status, situacao);
  if (!novo) return;

  const jaFez = await db.orderEvent.findFirst({
    where: {
      orderId: pedido.id,
      type: "ENVIO",
      description: { startsWith: MARCA_AUTO[novo] },
    },
    select: { id: true },
  });
  if (jaFez) return; // já andou uma vez: o que veio depois foi decisão de gente

  const detalhe =
    novo === "ENVIADO"
      ? `${MARCA_AUTO.ENVIADO} da transportadora (postagem confirmada)`
      : `${MARCA_AUTO.ENTREGUE} da transportadora`;

  // status e histórico na MESMA transação: a varredura roda em `after()` e
  // pode ser cortada no meio — pedido que amanhece "Entregue" sem uma linha
  // explicando deixa a lojista sem saber se foi gente ou robô
  const trocou = await db.$transaction(async (tx) => {
    // a mesma fila por pedido do bipe: o descarte não cruza com um bipe em voo
    await travarPedido(tx, pedido.id);
    const r = await tx.order.updateMany({
      where: { id: pedido.id, companyId, status: pedido.status as never },
      data: { status: novo },
    });
    if (r.count === 0) return false; // outra rodada/pessoa mudou antes: fica o dela
    // SAIU DA FILA DE SEPARAÇÃO (RN-060): o pacote foi postado com a separação
    // ainda em andamento — o rascunho não vale mais. As outras portas que
    // tiram o pedido da fila já descartavam; esta ficou de fora, e o rascunho
    // (com as peças "na produção") sobrevivia ao envio (achado da auditoria)
    if (saiuDaFila(pedido.status, novo)) await descartarSeparacaoAtiva(tx, companyId, pedido.id);
    await tx.orderEvent.create({
      data: { orderId: pedido.id, type: "ENVIO", description: detalhe },
    });
    return true;
  });
  if (!trocou) return;

  const dona = pedido.sellerId ? [pedido.sellerId] : null;
  const destinos =
    dona ??
    (
      await db.user.findMany({
        where: { companyId, role: { in: ["ADMIN", "MANAGER"] }, active: true },
        select: { id: true },
      })
    ).map((u) => u.id);
  if (destinos.length === 0) return;
  const titulo = novo === "ENVIADO" ? "🚚 Pedido postado" : "📦 Pedido entregue";
  const corpo = `${orderNumber(pedido.number)} · ${pedido.customer.name} — ${
    novo === "ENVIADO" ? "a caminho da cliente" : "chegou no destino"
  }`;
  await db.notification
    .createMany({
      data: destinos.map((userId) => ({
        companyId,
        userId,
        type: "PEDIDO",
        title: titulo,
        body: corpo,
        orderId: pedido.id,
      })),
    })
    .catch(() => {});
  await Promise.allSettled(
    destinos.map((userId) =>
      sendToUser(userId, {
        title: titulo,
        body: corpo,
        url: `/pedidos/${pedido.id}`,
        tag: `rastreio-${pedido.id}-${novo}`,
      })
    )
  );
}

/**
 * Varredura DE CARONA: atualiza os envios em trânsito mais esquecidos.
 * Uma trava atômica garante no máximo uma rodada por intervalo, mesmo com
 * várias abas abertas. Seguro para chamar de qualquer rota: nunca lança, e
 * quando não está na hora custa uma consulta.
 */
export async function atualizarRastreiosSeDevido(): Promise<void> {
  try {
    const agora = new Date();
    await db.systemHealth
      .createMany({ data: [{ id: "main" }], skipDuplicates: true })
      .catch(() => {});
    const claimed = await db.systemHealth.updateMany({
      where: {
        id: "main",
        OR: [
          { trackingRunAt: null },
          { trackingRunAt: { lt: new Date(agora.getTime() - VARREDURA_INTERVALO_MS) } },
        ],
      },
      data: { trackingRunAt: agora },
    });
    if (claimed.count === 0) return;

    const envios = await db.shipping.findMany({
      where: {
        meOrderId: { not: null },
        order: {
          // pedido CANCELADO sai da fila: não anda mais e só consumia consulta
          status: { not: "CANCELADO" as never },
          company: {
            // loja suspensa não consome chamada externa
            suspended: false,
            // MÓDULO ENVIOS É PAGO À PARTE: sem o interruptor ligado, a tela
            // devolve "não contratado" — a varredura não pode ficar rodando
            // por trás, gastando chamada e mexendo no status dos pedidos de
            // quem não contratou (revisão 14/08/2026)
            shippingEnabled: true,
          },
        },
        AND: [
          ondeRevisitar(agora),
          {
            OR: [
              // em trânsito, mas SEM peso morto: etiqueta comprada e nunca
              // postada há mais de 30 dias, ou postagem sem desfecho há mais
              // de 60, saem da fila — senão a fila só cresce e o envio de
              // hoje espera dias pela vez dele.
              {
                meStatus: { in: EM_TRANSITO },
                order: {
                  createdAt: {
                    gt: new Date(agora.getTime() - DESISTE_EM_TRANSITO_MS),
                  },
                },
              },
              // já entregue mas o PEDIDO ainda não sabe: acontece com envio
              // gravado antes desta automação existir e com a compra que só
              // foi paga depois de entregue. Sem esta linha, esse pedido
              // ficava parado para sempre (a fila só olhava "em trânsito").
              {
                meStatus: "ENTREGUE",
                order: {
                  status: {
                    in: (PAID_ORDER_STATUSES as readonly string[]).filter(
                      (s) => s !== "ENTREGUE"
                    ) as never,
                  },
                },
              },
            ],
          },
          {
            // etiqueta parada (nunca postada) também tem prazo de validade
            OR: [
              { meStatus: { notIn: ["COMPRADO", "GERANDO", "ETIQUETA"] } },
              { order: { createdAt: { gt: new Date(agora.getTime() - DESISTE_SEM_POSTAR_MS) } } },
            ],
          },
        ],
      },
      orderBy: [{ trackedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: POR_RODADA,
      select: {
        id: true,
        orderId: true,
        meOrderId: true,
        meStatus: true,
        trackingCode: true,
        shippedAt: true,
        deliveredAt: true,
        publicCode: true,
        prazoDias: true,
        previstoAte: true,
        order: { select: { companyId: true } },
      },
    });

    // UMA CHAMADA POR LOJA × 20 ENVIOS, algumas chamadas juntas, com relógio:
    // o que não coube fica sem marca e vai na frente na próxima rodada
    const semTempo = () => Date.now() - agora.getTime() > MS_ORCAMENTO_DA_RODADA;
    const chamadas = chamadasPorLoja(envios);
    for (let i = 0; i < chamadas.length; i += LOTE) {
      if (semTempo()) break;
      await Promise.allSettled(
        chamadas.slice(i, i + LOTE).map(async ({ companyId, envios: daLoja }) => {
          const mapa = await meTrackingLote(
            companyId,
            daLoja.map((e) => e.meOrderId!)
          ).catch(() => null);
          for (const e of daLoja) {
            let t: Awaited<ReturnType<typeof meTracking>>;
            if (mapa) t = mapa.get(e.meOrderId!) ?? null;
            else {
              // a chamada em lista falhou inteira: pergunta um a um, como
              // sempre foi (um id recusado não pode calar os outros 19)
              if (semTempo()) return;
              t = await meTracking(companyId, e.meOrderId!).catch(() => null);
            }
            if (!t) {
              // não respondeu: marca a tentativa para não travar a fila num envio só
              await db.shipping
                .update({ where: { id: e.id }, data: { trackedAt: agora } })
                .catch(() => {});
              continue;
            }
            await aplicarRastreio({ companyId, envio: e, tracking: t });
          }
        })
      );
    }

    // DEPOIS dos status frescos, o aviso de quem atrasou (RN-103) — na mesma
    // rodada e sob a mesma trava: nunca um 3º cron (ADR-002)
    await avisarAtrasados(new Date()).catch(() => {});
  } catch {
    /* varredura nunca derruba a tela que a chamou */
  }
}

/** quantos avisos de atraso saem por rodada (a rodada é de carona e tem relógio curto) */
const AVISOS_POR_RODADA = 50;

/**
 * O AVISO DE PACOTE ATRASADO, UMA VEZ POR PACOTE (RN-103): todo envio que a
 * régua da RN-102 diz atrasado (`ondeAtrasado`, a MESMA cláusula do cartão e
 * da aba Atenção) e ainda não avisou ganha UMA linha no sino de quem é dono
 * do pedido (sem dona, ou dona desativada, a gerência — a régua do "pacote
 * voltando"), a nota no histórico do pedido e o push no celular.
 *
 * Carimbo, nota e sino nascem na MESMA transação (a régua da casa, RN-051 e
 * RN-100: carimbar antes e o aviso falhar deixava o pacote mudo para sempre
 * — achado da revisão), com o carimbo tomado de forma atômica (`updateMany
 * … WHERE null`): duas rodadas que se cruzem não mandam o mesmo aviso. O
 * push sai DEPOIS do commit, de uma vez para todos (é o melhor esforço; o
 * sino é o registro). Quem recebe é lido UMA vez para o lote inteiro, não
 * uma consulta por pacote. Só envio de pedido ainda vivo para a varredura
 * (`DESISTE_EM_TRANSITO_MS`): o pacote que ela aposentou não ganha aviso
 * meses depois. Pedido cancelado, loja suspensa e loja sem o módulo ficam
 * de fora, como na varredura. Volta quantos avisou.
 */
export async function avisarAtrasados(agora: Date = new Date()): Promise<number> {
  const envios = await db.shipping.findMany({
    where: {
      ...ondeAtrasado(agora),
      atrasoAvisadoEm: null,
      meOrderId: { not: null },
      order: {
        status: { not: "CANCELADO" as never },
        createdAt: { gt: new Date(agora.getTime() - DESISTE_EM_TRANSITO_MS) },
        company: { suspended: false, shippingEnabled: true },
      },
    },
    orderBy: { shippedAt: "asc" }, // o mais antigo primeiro
    take: AVISOS_POR_RODADA,
    select: {
      id: true,
      meStatus: true,
      meCarrier: true,
      shippedAt: true,
      previstoAte: true,
      order: {
        select: {
          id: true,
          number: true,
          status: true,
          sellerId: true,
          companyId: true,
          customer: { select: { name: true } },
        },
      },
    },
  });
  if (envios.length === 0) return 0;

  // QUEM RECEBE, numa consulta só para o lote: a gerência ativa de cada loja
  // e as donas ativas dos pedidos (a desativada cai na gerência)
  const lojas = [...new Set(envios.map((e) => e.order.companyId))];
  const donas = [...new Set(envios.map((e) => e.order.sellerId).filter((id): id is string => Boolean(id)))];
  const pessoas = await db.user.findMany({
    where: {
      active: true,
      OR: [
        { companyId: { in: lojas }, role: { in: ["ADMIN", "MANAGER"] } },
        ...(donas.length ? [{ id: { in: donas } }] : []),
      ],
    },
    select: { id: true, companyId: true, role: true },
  });
  const gerencia = new Map<string, string[]>();
  const ativas = new Set<string>();
  for (const u of pessoas) {
    if (u.role === "ADMIN" || u.role === "MANAGER") gerencia.set(u.companyId, [...(gerencia.get(u.companyId) ?? []), u.id]);
    ativas.add(u.id);
  }
  const destinosDe = (e: (typeof envios)[number]) => {
    const dona = e.order.sellerId;
    // a dona tem que ser da MESMA loja (RN-013) e estar ativa
    if (dona && ativas.has(dona) && pessoas.some((u) => u.id === dona && u.companyId === e.order.companyId)) return [dona];
    return gerencia.get(e.order.companyId) ?? [];
  };

  const pushes: { userId: string; titulo: string; corpo: string; orderId: string }[] = [];
  let avisados = 0;
  for (const e of envios) {
    const aviso = avisoDeAtraso(
      { pedido: orderNumber(e.order.number), cliente: e.order.customer.name, transportadora: e.meCarrier },
      atrasoDoEnvio({ meStatus: e.meStatus, postadoEm: e.shippedAt, previstoAte: e.previstoAte }, agora)
    );
    if (!aviso) continue;
    const destinos = destinosDe(e);
    const gravou = await db
      .$transaction(async (tx) => {
        const pegou = await tx.shipping.updateMany({
          where: { id: e.id, atrasoAvisadoEm: null },
          data: { atrasoAvisadoEm: agora },
        });
        if (pegou.count === 0) return false; // outra rodada avisou no meio
        await tx.orderEvent.create({ data: { orderId: e.order.id, type: "ENVIO", description: aviso.evento } });
        if (destinos.length)
          await tx.notification.createMany({
            data: destinos.map((userId) => ({
              companyId: e.order.companyId,
              userId,
              type: "PEDIDO",
              title: aviso.titulo,
              body: aviso.corpo,
              orderId: e.order.id,
            })),
          });
        return true;
      })
      .catch(() => false);
    if (!gravou) continue;
    avisados += 1;
    for (const userId of destinos) pushes.push({ userId, titulo: aviso.titulo, corpo: aviso.corpo, orderId: e.order.id });
  }

  // o celular por último, tudo junto: o que está gravado já vale
  await Promise.allSettled(
    pushes.map((p) =>
      sendToUser(p.userId, { title: p.titulo, body: p.corpo, url: `/pedidos/${p.orderId}`, tag: `rastreio-${p.orderId}-${p.titulo}` })
    )
  );
  return avisados;
}
