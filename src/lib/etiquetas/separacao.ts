import { tipoDaCompradora } from "../nfe-natureza";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import type { SessionUser } from "../auth";
import { orderScope } from "../scope";
import { orderNumber, orderStatusLabel } from "../orders";
import { enderecoDoPedido } from "../envios/mapa";
import { siglaDoEstado } from "../envios/estados";
import { destinoCurto, diaDaPrevisao } from "./expedicao-regra";
import { sincronizarPedidoSemQuebrar } from "../financeiro/porta-vendas";
import {
  aplicarBipe,
  avaliarBipe,
  conciliarContagens,
  declararFalta,
  marcarNaMao,
  marcarPronta,
  definirNaMao,
  lerItensDaSeparacao,
  mesclarComGravado,
  passarParaProducao,
  podeConcluir,
  producaoDoPedido,
  resumoDaSeparacao,
  type ItemDaSeparacao,
  type PecaParaProducao,
  type ResultadoDoBipe,
  STATUS_NA_FILA,
} from "./separacao-regra";

export { STATUS_NA_FILA };


export type PedidoNaFila = {
  id: string;
  numero: string;
  cliente: string;
  vendedora: string | null;
  pecas: number;
  status: string;
  pagoEm: Date | null;
  /** separação em andamento: quem e desde quando */
  /** `minha`: é de quem está vendo a tela ("Separar o próximo" não pula a própria) */
  emAndamento: { quem: string; desde: Date; minha: boolean } | null;
  separadoEm: Date | null;
  /** RN-115 — o que a expedição precisa ver sem abrir o pedido */
  /** "Cidade/UF" (da etiqueta quando há; senão da ficha — `enderecoDoPedido`) */
  destino: string | null;
  frete: { valor: number; gratis: boolean };
  /** o plano da expedição: dia "AAAA-MM-DD" em que deve sair, e por onde */
  previsaoEnvio: string | null;
  transportadora: string | null;
  /** etiqueta já comprada aqui (não cancelada): "Correios SEDEX" — é fato, vale mais que o plano */
  etiqueta: string | null;
  /**
   * Os papéis da etiqueta comprada, para imprimir sem abrir o pedido: o
   * código de rastreio e, se ela saiu COM nota, a chave (o DANFE simplificado,
   * RN-111) — sem nota, o papel é a declaração de conteúdo. Nulo sem etiqueta.
   */
  papeis: { rastreio: string | null; chaveDaNota: string | null; contribuinte: boolean } | null;
  /** ainda não saiu da loja (status de fila): é quando o plano se edita */
  naLoja: boolean;
  /**
   * Saiu DE VERDADE (enviado, entregue, entregue a receber). Não é o avesso
   * de `naLoja`: o separado que foi CANCELADO, ou voltou a orçamento, não
   * está na loja e também não saiu — contá-lo como "enviado" seria mentira.
   */
  saiu: boolean;
  /**
   * RN-116 — peças deste pedido PASSADAS PARA A PRODUÇÃO (da separação em
   * andamento): quais, quantas e se só falta ela chegar. Nulo sem nada lá.
   */
  producao: { pecas: PecaParaProducao[]; total: number; prontas: number; nadaParaSeparar: boolean; soFaltaEla: boolean } | null;
};

/** Teto da fila: acima disso a tela DIZ que cortou (nunca esconde em silêncio). */
export const TETO_DA_FILA = 500;
/** Teto dos separados que já saíram (a conferência dos últimos 7 dias): acima disso a tela diz. */
export const TETO_DOS_ENVIADOS = 300;

const selecao = {
  id: true,
  number: true,
  status: true,
  paidAt: true,
  createdAt: true,
  separadoEm: true,
  shippingFee: true,
  freteGratis: true,
  previsaoEnvioEm: true,
  transportadoraPrevista: true,
  customer: { select: { name: true, city: true, state: true, cnpj: true, stateRegistration: true } },
  seller: { select: { name: true } },
  items: { select: { quantity: true, variantId: true } },
  shipping: { select: { city: true, state: true, meOrderId: true, meCarrier: true, meService: true, meStatus: true, trackingCode: true, nfeKey: true } },
  separacoes: {
    where: { concluidaEm: null, descartadaEm: null },
    select: { iniciadaEm: true, userId: true, itens: true, user: { select: { name: true } } },
    take: 1,
  },
} as const;

/**
 * O que o pedido tem na produção AGORA (RN-116): o gravado na separação em
 * andamento, cortado pelo pedido de hoje (a peça tirada do pedido some; a
 * quantidade diminuída corta) — a mesma mescla da tela do bipe, sem
 * precisar dos nomes de novo (vêm do gravado).
 */
function producaoDaLinha(
  itensDoPedido: { quantity: number; variantId: string | null }[],
  gravado: string | null | undefined
): PedidoNaFila["producao"] {
  const gravados = lerItensDaSeparacao(gravado);
  if (!gravados.some((g) => (g.producao ?? 0) > 0)) return null;
  const pedidas = new Map<string, number>();
  for (const i of itensDoPedido) {
    // toda variação nasce com código de barras (RN-059, gatilho do banco): buscar o código aqui seria um join por item da fila inteira
    if (i.variantId) pedidas.set(i.variantId, (pedidas.get(i.variantId) ?? 0) + i.quantity);
  }
  const porId = new Map(gravados.map((g) => [g.variantId, g]));
  const hoje: ItemDaSeparacao[] = [...pedidas].map(([variantId, pedida]) => {
    const g = porId.get(variantId);
    return { variantId, rotulo: g?.rotulo ?? "", detalhe: g?.detalhe ?? "", codigo: g?.codigo ?? "", pedida, bipada: 0, falta: 0 };
  });
  return producaoDoPedido(mesclarComGravado(hoje, gravados));
}

type PedidoLido = Prisma.OrderGetPayload<{ select: typeof selecao }>;

/** Os status em que o pacote já foi embora (RN-069: a venda a prazo entregue também). */
const STATUS_QUE_SAIU = new Set<string>(["ENVIADO", "ENTREGUE", "ENTREGUE_A_RECEBER"]);

function linha(p: PedidoLido, quemVe: string): PedidoNaFila {
  const { cidade, uf } = enderecoDoPedido(p);
  const etiquetaViva = p.shipping?.meOrderId && p.shipping.meStatus !== "CANCELADO";
  return {
    id: p.id,
    numero: orderNumber(p.number),
    cliente: p.customer.name,
    vendedora: p.seller?.name ?? null,
    pecas: p.items.reduce((s, i) => s + i.quantity, 0),
    status: orderStatusLabel[p.status] ?? p.status,
    pagoEm: p.paidAt,
    emAndamento: p.separacoes[0]
      ? { quem: p.separacoes[0].user?.name ?? "alguém", desde: p.separacoes[0].iniciadaEm, minha: p.separacoes[0].userId === quemVe }
      : null,
    separadoEm: p.separadoEm,
    // "Minas Gerais" (como a loja online grava) vira "MG": cabe na linha e na folha
    destino: destinoCurto(cidade, uf ? siglaDoEstado(uf) ?? uf : null),
    frete: { valor: p.shippingFee, gratis: p.freteGratis },
    previsaoEnvio: diaDaPrevisao(p.previsaoEnvioEm),
    transportadora: p.transportadoraPrevista,
    etiqueta: etiquetaViva ? [p.shipping?.meCarrier, p.shipping?.meService].filter(Boolean).join(" ") || "etiqueta comprada" : null,
    papeis: etiquetaViva
      ? {
          rastreio: p.shipping?.trackingCode ?? null,
          chaveDaNota: p.shipping?.nfeKey ?? null,
          contribuinte: tipoDaCompradora(p.customer) === "CONTRIBUINTE",
        }
      : null,
    naLoja: (STATUS_NA_FILA as readonly string[]).includes(p.status),
    saiu: STATUS_QUE_SAIU.has(p.status),
    // enquanto o pedido está na loja e tem separação EM ANDAMENTO — inclusive a
    // do pedido separado antes e aberto de novo: a peça passada ali também
    // precisa aparecer (achado da revisão)
    producao: (STATUS_NA_FILA as readonly string[]).includes(p.status) ? producaoDaLinha(p.items, p.separacoes[0]?.itens) : null,
  };
}

/**
 * A FOLHA DA EXPEDIÇÃO (RN-115): todo pedido pago que AINDA ESTÁ NA LOJA —
 * o que falta separar e o que já foi separado e espera o envio —, do pago há
 * mais tempo para o mais novo. É a mesma régua da fila (status, RN-007,
 * pedido com peça), sem o recorte do carimbo: o separado há 10 dias e ainda
 * não enviado é exatamente quem a folha precisa mostrar.
 */
export async function pedidosNaLoja(
  user: SessionUser,
  opcoes: { soASeparar?: boolean } = {}
): Promise<{ pedidos: PedidoNaFila[]; cortada: boolean }> {
  const where = {
    ...orderScope(user),
    status: { in: [...STATUS_NA_FILA] },
    items: { some: {} },
    ...(opcoes.soASeparar ? { separadoEm: null } : {}),
  };
  const [pedidos, total] = await Promise.all([
    db.order.findMany({
      where,
      select: selecao,
      orderBy: [{ paidAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
      take: TETO_DA_FILA,
    }),
    db.order.count({ where }),
  ]);
  return { pedidos: pedidos.map((p) => linha(p, user.id)), cortada: total > pedidos.length };
}

/**
 * A FILA DE SEPARAÇÃO (RN-060): todo pedido pago que ainda não foi separado,
 * do mais antigo para o mais novo (pela data do pagamento), com quem está
 * separando agora; e os separados nos últimos dias, para conferência.
 * Respeita a visibilidade de pedidos (RN-007): vendedora vê os dela.
 * Pedido sem nenhuma peça não entra (não há o que separar).
 */
export async function filaDeSeparacao(
  user: SessionUser
): Promise<{ aSeparar: PedidoNaFila[]; separados: PedidoNaFila[]; cortada: boolean; aguardandoCortada: boolean; enviadosCortados: boolean }> {
  const desde = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const baseWhere = { ...orderScope(user), status: { in: [...STATUS_NA_FILA] }, items: { some: {} } };
  const [aSeparar, totalASeparar, esperandoEnvio, jaSairam] = await Promise.all([
    db.order.findMany({
      where: { ...baseWhere, separadoEm: null },
      select: selecao,
      // pago sem carimbo de data (pedido antigo) é o mais antigo de todos:
      // NULL primeiro, senão ele caía no fim da fila
      orderBy: [{ paidAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
      take: TETO_DA_FILA,
    }),
    db.order.count({ where: { ...baseWhere, separadoEm: null } }),
    // SEPARADOS QUE AINDA ESTÃO NA LOJA (RN-115): todos, tenham o tempo que
    // tiverem — o pacote esquecido há 10 dias é quem mais precisa do plano de
    // envio. Consulta PRÓPRIA, do separado há mais tempo para o mais novo:
    // numa lista só com os que já saíram, a loja que separa 40 por dia passava
    // de 200 em uma semana e os mais ANTIGOS esperando envio caíam para fora
    // da tela, sem aviso (achado da auditoria, 11/12/2026)
    db.order.findMany({
      where: { ...orderScope(user), separadoEm: { not: null }, status: { in: [...STATUS_NA_FILA] } },
      select: selecao,
      orderBy: { separadoEm: "asc" },
      take: TETO_DA_FILA + 1,
    }),
    // os que já saíram: SÓ pelo carimbo dos últimos 7 dias — o pedido separado
    // de manhã e enviado à tarde continua na conferência
    db.order.findMany({
      where: { ...orderScope(user), separadoEm: { gte: desde }, status: { notIn: [...STATUS_NA_FILA] } },
      select: selecao,
      orderBy: { separadoEm: "desc" },
      take: TETO_DOS_ENVIADOS + 1,
    }),
  ]);
  return {
    aSeparar: aSeparar.map((p) => linha(p, user.id)),
    // quem espera o envio vem primeiro
    separados: [...esperandoEnvio.slice(0, TETO_DA_FILA), ...jaSairam.slice(0, TETO_DOS_ENVIADOS)].map((p) => linha(p, user.id)),
    cortada: totalASeparar > aSeparar.length,
    aguardandoCortada: esperandoEnvio.length > TETO_DA_FILA,
    enviadosCortados: jaSairam.length > TETO_DOS_ENVIADOS,
  };
}

export type EstadoDaSeparacao = {
  orderId: string;
  numero: string;
  cliente: string;
  itens: ItemDaSeparacao[];
  /** quem está separando (pode ser outra pessoa — a tela avisa) */
  quem: { id: string | null; nome: string; desde: Date } | null;
  jaSeparadoEm: Date | null;
  /** peças do pedido sem variação (apagada do cadastro): não dá para bipar */
  semCodigo: { rotulo: string; quantidade: number }[];
};

/** Os itens do pedido no formato da separação, com o código de cada variação. */
async function itensDoPedido(
  tx: Prisma.TransactionClient | typeof db,
  orderId: string
): Promise<{ itens: ItemDaSeparacao[]; semCodigo: EstadoDaSeparacao["semCodigo"] }> {
  const linhas = await tx.orderItem.findMany({
    where: { orderId },
    select: {
      variantId: true,
      name: true,
      color: true,
      size: true,
      quantity: true,
      variant: { select: { barcode: true, color: true, size: true } },
    },
    orderBy: { name: "asc" },
  });
  // a MESMA variação em duas linhas do pedido é uma só na separação
  const porVariacao = new Map<string, ItemDaSeparacao>();
  const semCodigo: EstadoDaSeparacao["semCodigo"] = [];
  for (const l of linhas) {
    if (!l.variantId || !l.variant?.barcode) {
      semCodigo.push({ rotulo: [l.name, l.color, l.size].filter(Boolean).join(" · "), quantidade: l.quantity });
      continue;
    }
    const atual = porVariacao.get(l.variantId);
    if (atual) {
      atual.pedida += l.quantity;
      continue;
    }
    porVariacao.set(l.variantId, {
      variantId: l.variantId,
      rotulo: l.name,
      detalhe: [l.variant.color ?? l.color, l.variant.size ?? l.size].filter(Boolean).join(" · "),
      codigo: l.variant.barcode,
      pedida: l.quantity,
      bipada: 0,
      falta: 0,
    });
  }
  return { itens: [...porVariacao.values()], semCodigo };
}

/**
 * O ESTADO da separação de um pedido (só leitura): as peças com o código
 * de cada uma, mescladas com o andamento gravado, e quem está separando.
 * Abrir a tela NÃO cria nada — a separação ativa nasce no PRIMEIRO BIPE
 * (a gerente que abre o pedido só para olhar não vira "em separação por"
 * na fila de todo mundo, achado da revisão).
 */
export async function estadoDaSeparacao(user: SessionUser, orderId: string): Promise<EstadoDaSeparacao | { erro: string }> {
  const pedido = await db.order.findFirst({
    where: { ...orderScope(user), id: orderId },
    select: { id: true, number: true, status: true, separadoEm: true, customer: { select: { name: true } } },
  });
  if (!pedido) return { erro: "Pedido não encontrado." };
  if (!(STATUS_NA_FILA as readonly string[]).includes(pedido.status)) {
    return { erro: `Só se separa pedido pago que ainda está na loja (este está "${orderStatusLabel[pedido.status] ?? pedido.status}").` };
  }
  const { itens, semCodigo } = await itensDoPedido(db, orderId);
  if (itens.length === 0 && semCodigo.length === 0) return { erro: "Este pedido não tem nenhuma peça — não há o que separar." };
  const ativa = await db.separacao.findFirst({
    where: { companyId: user.companyId, orderId, concluidaEm: null, descartadaEm: null },
    select: { userId: true, iniciadaEm: true, itens: true, user: { select: { name: true } } },
  });
  return {
    orderId,
    numero: orderNumber(pedido.number),
    cliente: pedido.customer.name,
    itens: ativa ? mesclarComGravado(itens, lerItensDaSeparacao(ativa.itens)) : itens,
    quem: ativa ? { id: ativa.userId, nome: ativa.user?.name ?? "alguém", desde: ativa.iniciadaEm } : null,
    jaSeparadoEm: pedido.separadoEm,
    semCodigo,
  };
}

/**
 * Trava por pedido dentro da transação: dois bipes ao mesmo tempo entram um
 * de cada vez. A porta de edição do pedido toma a MESMA trava ao trocar o
 * status — sem isso o primeiro bipe (que ainda vai criar a separação) e o
 * descarte do rascunho se cruzavam, e o rascunho nascia depois do descarte
 * (achado da revisão).
 */
export async function travarPedido(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderId}))`;
}

/**
 * A SEPARAÇÃO EM ANDAMENTO, lida DENTRO da transação e da trava: o pedido
 * tem que continuar na fila (cancelado ou devolvido a orçamento no meio
 * não aceita bipe nem conclusão — achado da revisão), e as peças são as de
 * AGORA do pedido, mescladas com a contagem gravada. NÃO cria nada: a
 * separação ativa nasce só no primeiro bipe ACEITO (`garantirAtiva`) — a
 * criada aqui ficava viva quando o bipe era recusado, e uma aba velha
 * abria uma separação nova por cima da concluída (achado da revisão,
 * reproduzido no Postgres).
 *
 * O CARIMBO VISTO: a tela manda o `separadoEm` que carregou; se o do banco
 * é outro, alguém concluiu em outra tela — esta não bipa por cima, e a
 * resposta diz isso (`motivo: "concluida-fora"`).
 */
export type RecusaDaSeparacao = { erro: string; motivo?: "concluida-fora" };
type SeparacaoAberta =
  | RecusaDaSeparacao
  | {
      ativa: { id: string; userId: string | null; itens: string } | null;
      doPedido: ItemDaSeparacao[];
      itens: ItemDaSeparacao[];
      semCodigo: EstadoDaSeparacao["semCodigo"];
    };
async function separacaoAberta(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  orderId: string,
  carimboVisto: string | null | undefined
): Promise<SeparacaoAberta> {
  const pedido = await tx.order.findFirst({ where: { id: orderId, companyId: user.companyId }, select: { status: true, separadoEm: true } });
  if (!pedido || !(STATUS_NA_FILA as readonly string[]).includes(pedido.status)) {
    return { erro: `Este pedido não está mais na fila (está "${pedido ? orderStatusLabel[pedido.status] ?? pedido.status : "apagado"}"). Nada foi registrado.` };
  }
  if (carimboVisto !== undefined && (pedido.separadoEm?.toISOString() ?? null) !== carimboVisto) {
    return { erro: "Este pedido já foi concluído em outra tela. Nada daqui foi registrado por cima.", motivo: "concluida-fora" };
  }
  const { itens: doPedido, semCodigo } = await itensDoPedido(tx, orderId);
  const ativa = await tx.separacao.findFirst({
    where: { companyId: user.companyId, orderId, concluidaEm: null, descartadaEm: null },
    select: { id: true, userId: true, itens: true },
  });
  return { ativa, doPedido, itens: ativa ? mesclarComGravado(doPedido, lerItensDaSeparacao(ativa.itens)) : doPedido, semCodigo };
}

/** A separação ativa nasce aqui, sob a trava do pedido (o índice parcial é a segunda tranca). */
async function garantirAtiva(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  orderId: string,
  aberta: Exclude<SeparacaoAberta, RecusaDaSeparacao>
): Promise<{ id: string }> {
  if (aberta.ativa) return aberta.ativa;
  return tx.separacao.create({
    data: { companyId: user.companyId, orderId, userId: user.id, itens: JSON.stringify(aberta.doPedido) },
    select: { id: true },
  });
}

/**
 * A LINHA SAIU DA PRODUÇÃO POR OUTRA PORTA (RN-116): a peça chegou e foi
 * conferida (bipe ou mão), ou alguém decidiu que o pacote sai sem ela. Fica
 * no histórico do pedido — sem isso ele dizia "passou para a produção" e
 * mais nada, e quem lê achava que a peça ainda estava sendo feita (achado da
 * revisão). Uma linha quando a produção daquela peça ZERA, não a cada bipe.
 */
async function anotarSaidaDaProducao(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  orderId: string,
  antes: ItemDaSeparacao | undefined,
  depois: ItemDaSeparacao | undefined,
  como: string
) {
  if (!antes || !depois || (antes.producao ?? 0) === 0 || (depois.producao ?? 0) > 0) return;
  await tx.orderEvent.create({
    data: {
      orderId,
      type: "SEPARACAO",
      description: `Saiu da produção: ${antes.producao}× ${`${antes.rotulo} ${antes.detalhe}`.trim()} — ${como} (${user.name})`,
      userId: user.id,
    },
  });
}

/**
 * REGISTRAR UM BIPE no servidor (a segunda tranca, RN-060): a mesma regra
 * do navegador, sobre o que está gravado. Quem bipa vira o responsável da
 * separação ativa (assume).
 */
export async function registrarBipe(
  user: SessionUser,
  orderId: string,
  codigo: string,
  carimboVisto?: string | null
): Promise<ResultadoDoBipe | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({ where: { ...orderScope(user), id: orderId }, select: { id: true } });
  if (!pedido) return { erro: "Pedido não encontrado." };
  return db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, carimboVisto);
    if ("erro" in aberta) return aberta;
    const r = avaliarBipe(aberta.itens, codigo);
    if (r.aceito) {
      const ativa = await garantirAtiva(tx, user, orderId, aberta);
      await tx.separacao.update({
        where: { id: ativa.id },
        data: { itens: JSON.stringify(aplicarBipe(aberta.itens, r)), userId: user.id },
      });
      await anotarSaidaDaProducao(tx, user, orderId, aberta.itens[r.indice], r.item, "a peça chegou e foi bipada");
    }
    return r;
  });
}

/** Declarar FALTA numa linha (não tinha a peça): fica gravado e a conclusão passa a ser possível. */
export async function registrarFalta(
  user: SessionUser,
  orderId: string,
  variantId: string,
  falta: number,
  carimboVisto?: string | null
): Promise<{ ok: true } | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({ where: { ...orderScope(user), id: orderId }, select: { id: true } });
  if (!pedido) return { erro: "Pedido não encontrado." };
  return db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, carimboVisto);
    if ("erro" in aberta) return aberta;
    if (!aberta.itens.some((i) => i.variantId === variantId)) return { erro: "Essa peça não está no pedido." };
    const itens = declararFalta(aberta.itens, variantId, falta);
    const ativa = await garantirAtiva(tx, user, orderId, aberta);
    await tx.separacao.update({ where: { id: ativa.id }, data: { itens: JSON.stringify(itens), userId: user.id } });
    await anotarSaidaDaProducao(tx, user, orderId, aberta.itens.find((i) => i.variantId === variantId), itens.find((i) => i.variantId === variantId), "o pacote vai sair sem ela");
    return { ok: true };
  });
}

/**
 * PASSAR PARA A PRODUÇÃO (RN-116): a peça não está na arara e a confecção
 * vai fazer. Pela MESMA porta do bipe e da falta — trava por pedido, pedido
 * ainda na fila, carimbo visto —, a quantidade é cortada no servidor, e o
 * que mudou vai para o histórico do pedido com quem mudou (na mesma
 * transação). O pedido NÃO conclui enquanto houver peça lá: ele espera.
 * Quem passa assume a separação (é quem está cuidando do pedido).
 */
export async function registrarProducao(
  user: SessionUser,
  orderId: string,
  variantId: string,
  quantidade: number,
  carimboVisto?: string | null
): Promise<{ ok: true; item: ItemDaSeparacao } | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({ where: { ...orderScope(user), id: orderId }, select: { id: true } });
  if (!pedido) return { erro: "Pedido não encontrado." };
  return db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, carimboVisto);
    if ("erro" in aberta) return aberta;
    const antes = aberta.itens.find((i) => i.variantId === variantId);
    if (!antes) return { erro: "Essa peça não está no pedido." };
    const eraNaProducao = antes.producao ?? 0;
    let itens = passarParaProducao(aberta.itens, variantId, quantidade);
    let item = itens.find((i) => i.variantId === variantId)!;
    const ficou = item.producao ?? 0;
    if (ficou === eraNaProducao && item.falta === antes.falta) return { ok: true, item };
    // a data é de quando a linha ENTROU na produção (mudar a quantidade não a renova)
    if (ficou > 0 && !item.producaoEm) {
      itens = itens.map((i) => (i.variantId === variantId ? { ...i, producaoEm: new Date().toISOString() } : i));
      item = itens.find((i) => i.variantId === variantId)!;
    }
    const ativa = await garantirAtiva(tx, user, orderId, aberta);
    await tx.separacao.update({ where: { id: ativa.id }, data: { itens: JSON.stringify(itens), userId: user.id } });
    if (ficou !== eraNaProducao) {
      const nome = `${item.rotulo} ${item.detalhe}`.trim();
      await tx.orderEvent.create({
        data: {
          orderId,
          type: "SEPARACAO",
          description:
            ficou === 0
              ? `${user.name} tirou da produção: ${nome} (eram ${eraNaProducao})`
              : eraNaProducao === 0
                ? `${user.name} passou para a PRODUÇÃO: ${ficou}× ${nome} — não tinha no estoque; o pedido espera a peça`
                : `${user.name} mudou o que está na produção: ${ficou}× ${nome} (eram ${eraNaProducao})`,
          userId: user.id,
        },
      });
    }
    return { ok: true, item };
  });
}

/**
 * MARCAR COMO PRONTA (RN-117): a peça deste pedido voltou da produção. Quem
 * marca é a expedição, pedido por pedido, na lista "O que produzir" — a
 * produção só olha a TV. Pela MESMA fila por pedido do bipe, com o pedido
 * ainda na loja; vale para tudo que a linha tem na produção e desmarcar
 * zera. NÃO fecha a linha (a conferência é que fecha) e NÃO assume a
 * separação: quem avisa que chegou não é, por isso, quem está separando.
 * O que mudou vai para o histórico do pedido, na mesma transação.
 */
export async function registrarPronta(
  user: SessionUser,
  orderId: string,
  variantId: string,
  pronta: boolean
): Promise<{ ok: true; item: ItemDaSeparacao } | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({ where: { ...orderScope(user), id: orderId }, select: { id: true } });
  if (!pedido) return { erro: "Pedido não encontrado." };
  return db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, undefined);
    if ("erro" in aberta) return aberta;
    const antes = aberta.itens.find((i) => i.variantId === variantId);
    if (!antes) return { erro: "Essa peça não está no pedido." };
    if (!aberta.ativa || (antes.producao ?? 0) === 0) {
      return { erro: "Essa peça não está mais na produção deste pedido (já foi conferida ou tirada de lá). Atualize a tela." };
    }
    let itens = marcarPronta(aberta.itens, variantId, pronta);
    let item = itens.find((i) => i.variantId === variantId)!;
    const era = antes.pronta ?? 0;
    const ficou = item.pronta ?? 0;
    if (ficou === era) return { ok: true, item };
    if (ficou > 0) {
      itens = itens.map((i) => (i.variantId === variantId ? { ...i, prontaEm: new Date().toISOString() } : i));
      item = itens.find((i) => i.variantId === variantId)!;
    }
    await tx.separacao.update({ where: { id: aberta.ativa.id }, data: { itens: JSON.stringify(itens) } });
    const nome = `${item.rotulo} ${item.detalhe}`.trim();
    await tx.orderEvent.create({
      data: {
        orderId,
        type: "SEPARACAO",
        description:
          ficou > 0
            ? `${user.name} marcou como PRONTA: ${ficou}× ${nome} — voltou da produção; falta conferir no pedido`
            : `${user.name} desfez o "pronta": ${era}× ${nome} — continua na produção`,
        userId: user.id,
      },
    });
    return { ok: true, item };
  });
}

/**
 * A PRODUÇÃO NA TV (RN-117): só o que a tela da parede mostra — as
 * separações em andamento com peça na produção, dos pedidos que a pessoa
 * enxerga (RN-007) e que ainda estão na loja. Porta leve: não lê a fila
 * inteira, só quem tem a palavra "producao" no rascunho.
 */
export async function producaoParaATv(user: SessionUser) {
  const linhas = await db.separacao.findMany({
    where: {
      companyId: user.companyId,
      concluidaEm: null,
      descartadaEm: null,
      itens: { contains: '"producao":' },
      order: { ...orderScope(user), status: { in: [...STATUS_NA_FILA] } },
    },
    select: {
      itens: true,
      order: {
        select: { id: true, number: true, paidAt: true, previsaoEnvioEm: true, customer: { select: { name: true } }, items: { select: { quantity: true, variantId: true } } },
      },
    },
    orderBy: { iniciadaEm: "asc" },
    // uma a mais que o teto: é como se sabe que cortou (a TV DIZ, nunca esconde em silêncio)
    take: TETO_DA_FILA + 1,
  });
  const pedidos = linhas
    .slice(0, TETO_DA_FILA)
    .map((l) => ({
      id: l.order.id,
      numero: orderNumber(l.order.number),
      cliente: l.order.customer.name,
      pagoEm: l.order.paidAt?.toISOString() ?? null,
      previsaoEnvio: diaDaPrevisao(l.order.previsaoEnvioEm),
      producao: producaoDaLinha(l.order.items, l.itens),
    }))
    .filter((l) => l.producao);
  return { pedidos, cortada: linhas.length > TETO_DA_FILA };
}

/**
 * CONFERIR NA MÃO, sem leitor (pedido do dono, 10/12/2026): um clique na
 * linha fecha o que falta dela; outro clique desmarca. Passa pela MESMA
 * porta do bipe — trava por pedido, pedido ainda na fila, carimbo visto —
 * e quem decide a quantidade é o SERVIDOR, sobre o que está gravado (a tela
 * só diz qual linha e se marca ou desmarca). Quem marca assume a separação.
 * Desmarcar uma linha que não tem nada na mão não cria separação nenhuma.
 */
export async function registrarNaMao(
  user: SessionUser,
  orderId: string,
  variantId: string,
  /** true = fecha o que falta da linha; false = desmarca; NÚMERO = quantas foram conferidas na mão (cortado no que sobra da linha) */
  alvo: boolean | number,
  carimboVisto?: string | null
): Promise<{ ok: true; item: ItemDaSeparacao } | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({ where: { ...orderScope(user), id: orderId }, select: { id: true } });
  if (!pedido) return { erro: "Pedido não encontrado." };
  return db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, carimboVisto);
    if ("erro" in aberta) return aberta;
    const antes = aberta.itens.find((i) => i.variantId === variantId);
    if (!antes) return { erro: "Essa peça não está no pedido." };
    const itens = typeof alvo === "number" ? definirNaMao(aberta.itens, variantId, alvo) : marcarNaMao(aberta.itens, variantId, alvo);
    const item = itens.find((i) => i.variantId === variantId)!;
    if ((item.naMao ?? 0) !== (antes.naMao ?? 0)) {
      const ativa = await garantirAtiva(tx, user, orderId, aberta);
      await tx.separacao.update({ where: { id: ativa.id }, data: { itens: JSON.stringify(itens), userId: user.id } });
      await anotarSaidaDaProducao(tx, user, orderId, antes, item, "a peça chegou e foi conferida na mão");
    }
    return { ok: true, item };
  });
}

/**
 * CONCLUIR: só com TODA linha fechada (bipada + falta = pedida). A contagem
 * que vale é a do SERVIDOR (cada bipe confirmado pela segunda tranca); do
 * navegador entra só a falta declarada. Carimba `Order.separadoEm`, muda o
 * status para SEPARAÇÃO (condicionado ao status atual: pago ou em
 * produção) e escreve no histórico do pedido QUEM separou e o que faltou.
 * Falta avisa a vendedora do pedido (sem dona, a gerência) no sino — pacote
 * sai incompleto e alguém precisa falar com a cliente.
 */
export async function concluirSeparacao(
  user: SessionUser,
  orderId: string,
  faltas: { variantId: string; falta: number }[],
  carimboVisto?: string | null,
  /** a porta do Financeiro roda no `after()` do Next; o script de prova (fora de request) passa a dele */
  avisarFinanceiro: (orderId: string) => void = sincronizarPedidoSemQuebrar
): Promise<{ ok: true; faltas: number; pecas: number; naMao: number; proximo: { id: string; numero: string; cliente: string } | null } | RecusaDaSeparacao> {
  const pedido = await db.order.findFirst({
    where: { ...orderScope(user), id: orderId },
    select: { id: true, number: true, status: true, sellerId: true, companyId: true, customer: { select: { name: true } } },
  });
  if (!pedido) return { erro: "Pedido não encontrado." };
  const resultado = await db.$transaction(async (tx) => {
    await travarPedido(tx, orderId);
    const aberta = await separacaoAberta(tx, user, orderId, carimboVisto);
    if ("erro" in aberta) return aberta;
    const { semCodigo } = aberta;
    const itens = conciliarContagens(aberta.itens, faltas);
    if (!podeConcluir(itens, semCodigo.length)) {
      const r = resumoDaSeparacao(itens);
      return {
        erro:
          r.producao > 0
            ? `Este pedido ainda espera ${r.producao} peça(s) da produção${r.faltamBipar > r.producao ? ` e tem mais ${r.faltamBipar - r.producao} para conferir` : ""}. Quando chegarem, bipe ou marque; se o pacote vai sair sem elas, mude para "sai sem ela" na linha.`
            : r.faltamBipar > 0
            ? `O servidor confirmou ${r.bipadas + r.naMao} de ${r.pedidas} peças; ainda faltam ${r.faltamBipar}. Bipe ou marque o que falta, ou declare a falta na linha.`
            : "Este pedido não tem peça para conferir.",
      } as const;
    }
    const r = resumoDaSeparacao(itens);
    const agora = new Date();
    // O CARIMBO É CONDICIONADO AO STATUS, no mesmo comando: a tela do
    // pedido não passa pela trava desta separação, então entre a leitura
    // lá em cima e esta escrita o pedido pode ter sido cancelado — e aí
    // nada aqui pode ficar gravado (achado da revisão). Zero linhas =
    // desiste antes de escrever qualquer coisa.
    const carimbo = await tx.order.updateMany({
      where: { id: orderId, companyId: user.companyId, status: { in: [...STATUS_NA_FILA] } },
      data: { separadoEm: agora },
    });
    if (carimbo.count === 0) return { erro: "O pedido saiu da fila enquanto você separava (cancelado ou enviado). Nada foi registrado." } as const;
    // sem bipe nenhum (pedido conferido na mão) a separação nasce e fecha aqui
    const ativa = await garantirAtiva(tx, user, orderId, aberta);
    await tx.separacao.update({
      where: { id: ativa.id },
      data: { itens: JSON.stringify(itens), faltas: r.faltas, concluidaEm: agora, userId: user.id },
    });
    // status: só de PAGO/EM_PRODUCAO para SEPARACAO (condicionado — a
    // corrida com a tela do pedido não passa por cima de um status novo);
    // e a troca de status entra no histórico como toda troca
    const mudouStatus = await tx.order.updateMany({
      where: { id: orderId, status: { in: ["PAGO", "EM_PRODUCAO"] } },
      data: { status: "SEPARACAO" },
    });
    if (mudouStatus.count > 0) {
      await tx.orderEvent.create({
        data: { orderId, type: "STATUS", description: `Status alterado para "${orderStatusLabel.SEPARACAO}" por ${user.name}`, userId: user.id },
      });
    }
    const faltasTexto = itens
      .filter((i) => i.falta > 0)
      .map((i) => `${i.falta}× ${i.rotulo} ${i.detalhe}`.trim())
      .join("; ");
    const naMao = semCodigo.length > 0 ? ` ${semCodigo.reduce((t, x) => t + x.quantidade, 0)} peça(s) sem código conferida(s) na mão.` : "";
    await tx.orderEvent.create({
      data: {
        orderId,
        type: "SEPARACAO",
        description:
          // o histórico DIZ como cada peça foi conferida: o clique não
          // confere a peça como o leitor, e quem lê depois precisa saber
          // nada bipado nem conferido (tudo em falta, ou só peça sem código): dizer
          // "com leitor: 0 de 3" contaria uma conferência que não houve (auditoria)
          (r.naMao === 0 && r.bipadas === 0
            ? `Separação concluída por ${user.name} sem peça conferida (de ${r.pedidas} com código)`
            : r.naMao === 0
            ? `Separado com leitor por ${user.name}: ${r.bipadas} de ${r.pedidas} peças bipadas`
            : r.bipadas === 0
              ? `Separado SEM leitor por ${user.name}: ${r.naMao} de ${r.pedidas} ${r.pedidas === 1 ? "peça conferida" : "peças conferidas"} na mão (clique)`
              : `Separado por ${user.name}: ${r.bipadas} ${r.bipadas === 1 ? "peça bipada" : "peças bipadas"} e ${r.naMao} ${r.naMao === 1 ? "conferida" : "conferidas"} na mão (clique), de ${r.pedidas}`) +
          (r.faltas > 0 ? `. FALTOU: ${faltasTexto}` : ".") +
          naMao,
        userId: user.id,
      },
    });
    if (r.faltas > 0) {
      const destinos = pedido.sellerId
        ? [pedido.sellerId]
        : (await tx.user.findMany({ where: { companyId: pedido.companyId, role: { in: ["ADMIN", "MANAGER"] }, active: true }, select: { id: true } })).map((u) => u.id);
      if (destinos.length > 0) {
        await tx.notification.createMany({
          data: destinos.map((userId) => ({
            companyId: pedido.companyId,
            userId,
            type: "PEDIDO",
            title: `Pedido ${orderNumber(pedido.number)} separado com FALTA`,
            body: `${pedido.customer.name}: faltou ${faltasTexto}. Combine com a cliente antes de enviar.`,
            orderId,
          })),
        });
      }
    }
    return { ok: true, faltas: r.faltas, pecas: r.bipadas, naMao: r.naMao } as const;
  }, { timeout: 15_000 });
  if (!("ok" in resultado)) return resultado;
  // MODO BANCADA: quem separa 40 pedidos por dia não volta para a lista a
  // cada um — a resposta já diz qual é o próximo da fila: o mais antigo que
  // NINGUÉM MAIS está separando (abrir sozinho o pedido da colega faria o
  // primeiro bipe assumir a separação dela — achado da revisão). Uma
  // consulta só, com o recorte de quem vê (RN-007).
  // e que não esteja só ESPERANDO A PRODUÇÃO (RN-116): ali não há o que
  // separar agora — os candidatos são lidos em lote e o primeiro com
  // trabalho de verdade ganha
  const candidatos = await db.order.findMany({
    where: {
      ...orderScope(user),
      id: { not: orderId },
      status: { in: [...STATUS_NA_FILA] },
      separadoEm: null,
      items: { some: {} },
      separacoes: { none: { concluidaEm: null, descartadaEm: null, userId: { not: user.id } } },
    },
    select: {
      id: true,
      number: true,
      customer: { select: { name: true } },
      items: selecao.items,
      separacoes: { where: { concluidaEm: null, descartadaEm: null }, select: { itens: true }, take: 1 },
    },
    orderBy: [{ paidAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: 200,
  });
  const proximo = candidatos.find((c) => !producaoDaLinha(c.items, c.separacoes[0]?.itens)?.soFaltaEla);
  const saida = { ...resultado, proximo: proximo ? { id: proximo.id, numero: orderNumber(proximo.number), cliente: proximo.customer.name } : null };
  // toda transição de status passa pela porta do Financeiro (RN-033) — de
  // pago para separação ela não muda dinheiro, mas a régua é "toda"
  avisarFinanceiro(orderId);
  return saida;
}

/**
 * O PEDIDO MUDOU DEPOIS DE SEPARADO → volta para a fila. Chamado pela porta
 * de edição do pedido quando o PACOTE muda (variação × quantidade; só preço
 * não conta) e pelas portas que o fazem VOLTAR a ser pago (reaberto de
 * cancelado/orçamento, Pix do gateway): o pacote separado ontem não é mais o
 * pedido de hoje, e sem isso ele sumia da fila como se estivesse pronto
 * (achado da revisão). Só mexe em quem tem o carimbo; o histórico da
 * separação anterior fica.
 */
export async function desfazerCarimboDeSeparacao(tx: Prisma.TransactionClient | typeof db, companyId: string, orderId: string): Promise<void> {
  await tx.order.updateMany({ where: { id: orderId, companyId, separadoEm: { not: null } }, data: { separadoEm: null } });
}

/**
 * O PEDIDO SAIU DA FILA com a separação em andamento (cancelado, devolvido
 * a orçamento ou a aguardando pagamento): o rascunho é DESCARTADO — as
 * peças voltaram para a arara e "2 de 5 bipadas" não vale mais. Ao voltar
 * a pago, a separação recomeça do zero (pergunta do dono, 19/09/2026:
 * "pago → orçamento → pago de novo não pode duplicar" — não duplica: a
 * fila é derivada do pedido, uma linha por pedido; o que muda é que o
 * rascunho velho não volta). A linha fica, carimbada, para o histórico.
 */
export async function descartarSeparacaoAtiva(tx: Prisma.TransactionClient | typeof db, companyId: string, orderId: string): Promise<void> {
  await tx.separacao.updateMany({
    where: { companyId, orderId, concluidaEm: null, descartadaEm: null },
    data: { descartadaEm: new Date() },
  });
}
