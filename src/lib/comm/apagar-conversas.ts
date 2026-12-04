/**
 * APAGAR AS CONVERSAS DE UMA LOJA E COMEÇAR DO ZERO (RN-114).
 *
 * Pedido da Entre Linhas (04/12/2026): a loja ia conectar o WhatsApp pela
 * primeira vez e a Central já tinha 1.744 conversas abertas — todas nascidas
 * dos pedidos do catálogo (RN-049: por trás tudo nasce, mesmo sem WhatsApp).
 * A dona não quis encerrar, quis APAGAR e começar limpa.
 *
 * O que sai: as conversas e as mensagens delas (texto, mídia, reações), por
 * cascata do banco. O que FICA, de propósito: clientes, pedidos (só perdem o
 * vínculo com a conversa — `Order.conversationId` vira nulo), carteira,
 * funil, tarefas, financeiro e a Central de Comunicação (o registro do que o
 * sistema fez não se apaga junto com o que ele apagou).
 *
 * Três decisões:
 *  1. EM ETAPAS, com orçamento de tempo. Mensagem com mídia mora como
 *     data-URL no banco (dívida nº 1): apagar milhares de uma vez numa
 *     transação só é o tipo de coisa que a Vercel corta no meio. Cada etapa
 *     apaga lotes pequenos até o prazo e diz quantas RESTAM; quem chama repete.
 *  2. COM CORTE. Só conversa criada ATÉ o instante em que a limpeza começou
 *     é apagada — a cliente que escrever durante a limpeza abre conversa nova
 *     e ela sobrevive. "Começar do zero" não pode comer o primeiro atendimento.
 *  3. Sempre recortado pela loja (RN-013): o `companyId` entra em toda
 *     consulta, inclusive na que apaga.
 *  4. CONVERSA COM ATIVIDADE DEPOIS DO CORTE FICA (achado da revisão): a
 *     cliente antiga que escreve no meio da limpeza reabre uma conversa
 *     criada meses atrás — olhando só a data de criação, a mensagem nova ia
 *     embora junto, sem ninguém ver. Ela fica, com o histórico, e a tela diz
 *     quantas ficaram.
 *  5. Os dois vínculos que a cascata SOLTA têm índice (migrações
 *     20261204100000 e 20261204100100): sem eles, cada mensagem apagada
 *     varria a tabela de mensagens da plataforma inteira — medido com 300
 *     mil mensagens, um lote de 100 conversas levava 9 s; com eles, 7 ms.
 */
import { db } from "@/lib/db";

/** Conversas por lote: pequeno o bastante para um lote com mídia não estourar. */
export const CONVERSAS_POR_LOTE = 100;
/** Quanto tempo uma etapa trabalha antes de devolver o que resta. */
export const MS_ORCAMENTO_DA_ETAPA = 20_000;

export type ContagemDeConversas = { conversas: number; mensagens: number };

/**
 * O corte pedido por quem chama, nunca no futuro: um corte adiantado apagaria
 * a conversa que ainda vai nascer. Torto ou ausente vale AGORA.
 */
export function corteSeguro(pedido: string | null | undefined, agora: Date = new Date()): Date {
  if (!pedido) return agora;
  const d = new Date(pedido);
  if (Number.isNaN(d.getTime())) return agora;
  return d.getTime() > agora.getTime() ? agora : d;
}

/**
 * QUAIS conversas a limpeza apaga — a régua é UMA, para a contagem da
 * confirmação, para o lote e para o "quantas restam": da loja, criada até o
 * corte e SEM atividade depois dele (mensagem que chegou, que saiu ou a bolha
 * do pedido do catálogo).
 */
export function ondeApagar(companyId: string, corte: Date) {
  return {
    companyId,
    createdAt: { lte: corte },
    lastMessageAt: { lte: corte },
    AND: [
      { OR: [{ lastInboundAt: null }, { lastInboundAt: { lte: corte } }] },
      { OR: [{ lastOutboundAt: null }, { lastOutboundAt: { lte: corte } }] },
    ],
  };
}

/** Quantas conversas e mensagens a limpeza alcança. */
export async function contarConversasDaLoja(
  companyId: string,
  corte: Date = new Date()
): Promise<ContagemDeConversas> {
  const onde = ondeApagar(companyId, corte);
  const [conversas, mensagens] = await Promise.all([
    db.conversation.count({ where: onde }),
    db.message.count({ where: { conversation: onde } }),
  ]);
  return { conversas, mensagens };
}

export type EtapaDaLimpeza = {
  /** conversas apagadas NESTA etapa */
  apagadas: number;
  /** conversas que ainda restam para apagar — zero = terminou */
  restam: number;
  /**
   * conversas antigas que FICARAM porque tiveram mensagem depois do corte —
   * a tela diz, para ninguém procurar por que a Central não zerou
   */
  poupadas: number;
};

/**
 * Uma etapa da limpeza: apaga lotes até acabar ou até o prazo. Sempre pelo
 * menos um lote por etapa — senão quem chama repetiria a mesma etapa para
 * sempre (a régua da sincronização em etapas da Nuvemshop).
 */
export async function apagarEtapaDeConversas(
  companyId: string,
  corte: Date,
  opcoes: { orcamentoMs?: number; porLote?: number } = {}
): Promise<EtapaDaLimpeza> {
  const orcamento = opcoes.orcamentoMs ?? MS_ORCAMENTO_DA_ETAPA;
  const porLote = opcoes.porLote ?? CONVERSAS_POR_LOTE;
  const onde = ondeApagar(companyId, corte);
  const inicio = Date.now();
  let apagadas = 0;
  do {
    const lote = await db.conversation.findMany({
      where: onde,
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: porLote,
    });
    if (lote.length === 0) break;
    const ids = lote.map((c) => c.id);
    // O AVISO DO SINO NÃO FICA APONTANDO PARA O NADA: `convId` não tem chave
    // no banco (a unificação de contatos também cuida dele à mão). O aviso
    // fica, só deixa de abrir uma conversa que não existe mais.
    await db.notification.updateMany({
      where: { companyId, convId: { in: ids } },
      data: { convId: null },
    });
    // a régua INTEIRA vai de novo no comando que apaga: isolamento não
    // depende de a lista de ids ter sido montada certo uma linha acima, e a
    // conversa que recebeu mensagem entre a leitura e este comando escapa
    const r = await db.conversation.deleteMany({
      where: { ...onde, id: { in: ids } },
    });
    apagadas += r.count;
    if (lote.length < porLote) break;
  } while (Date.now() - inicio < orcamento);
  const [restam, antigas] = await Promise.all([
    db.conversation.count({ where: onde }),
    db.conversation.count({ where: { companyId, createdAt: { lte: corte } } }),
  ]);
  return { apagadas, restam, poupadas: antigas - restam };
}
