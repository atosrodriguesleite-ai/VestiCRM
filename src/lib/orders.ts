import { precoComDesconto } from "./catalogo/condicoes-da-campanha";
import type { OrderStatus, PaymentMethod, Prisma } from "@prisma/client";
import { dataDoDia, diaSP } from "./dia";
import { precosDoTamanho } from "./preco-por-tamanho";

export const orderStatusLabel: Record<OrderStatus, string> = {
  ORCAMENTO: "Orçamento",
  AGUARDANDO_PAGAMENTO: "Aguardando pagamento",
  ENTREGUE_A_RECEBER: "Entregue · a receber",
  PAGO: "Pago",
  EM_PRODUCAO: "Em produção",
  SEPARACAO: "Separação",
  ENVIADO: "Enviado",
  ENTREGUE: "Entregue",
  CANCELADO: "Cancelado",
};

export const orderStatusColor: Record<OrderStatus, string> = {
  ORCAMENTO: "#64748b",
  AGUARDANDO_PAGAMENTO: "#d97706",
  // laranja de ALERTA, de propósito (pedido do dono, 05/10/2026): o verde-água
  // lia como "concluído", e aqui a cliente levou a mercadoria SEM pagar
  ENTREGUE_A_RECEBER: "#ea580c",
  PAGO: "#059669",
  EM_PRODUCAO: "#c4622d",
  SEPARACAO: "#5c5636",
  ENVIADO: "#8a4420",
  ENTREGUE: "#10b981",
  CANCELADO: "#e11d48",
};

/**
 * Regra de faturamento do produto: SÓ EXISTE VENDA SE HOUVE PAGAMENTO.
 * Estados avançados (produção, separação, envio, entrega) implicam pago.
 * Toda métrica de faturamento/venda/conversão deve filtrar por estes status.
 */
export const PAID_ORDER_STATUSES: OrderStatus[] = [
  "PAGO",
  "EM_PRODUCAO",
  "SEPARACAO",
  "ENVIADO",
  "ENTREGUE",
];

/**
 * RN-069 · VENDA A PRAZO — "Entregue · a receber".
 *
 * A cliente levou a mercadoria e paga depois ("compra hoje, paga mês que
 * vem"). Pedido do dono (02/10/2026): não contar dinheiro que não entrou —
 * então este status fica FORA da lista de faturamento acima, de propósito, e
 * só entra quando virar PAGO. O que ele faz enquanto isso:
 *
 *  • estoque: segura/baixa como todo pedido (RN-003) e conta como "saiu da
 *    loja" no Estoque (não está mais na arara);
 *  • financeiro: vira CONTA A RECEBER em aberto com vencimento (+30 dias),
 *    sem baixa — aparece em Contas a Receber, no Fluxo previsto e, vencida,
 *    na Inadimplência com a cobrança pelo WhatsApp (RN-034);
 *  • comissão: conta NA ENTREGA (decisão do dono), pela lista abaixo.
 *
 * "Condicional" (levou para ver, pode devolver) é OUTRA coisa e não é isto.
 */

/**
 * "Vale dinheiro, mas ainda não recebido": a conta a receber existe e está
 * em aberto. É a lista que a porta do Financeiro, as tarefas ("ainda
 * devendo") e o funil (etapa Pagamento) usam — derivada, para o status novo
 * não se perder numa lista escrita à mão.
 */
export const A_RECEBER_STATUSES: OrderStatus[] = ["AGUARDANDO_PAGAMENTO", "ENTREGUE_A_RECEBER"];

/** Prazo padrão da venda a prazo: a conta a receber vence 30 dias depois da entrega. */
export const PRAZO_ENTREGUE_A_RECEBER_DIAS = 30;

/**
 * COMISSÃO CONTA NA ENTREGA (RN-069, decisão do dono): a lista do faturamento
 * mais a venda a prazo. É a ÚNICA lista que difere da de faturamento — e
 * difere de propósito.
 */
export const COMMISSION_ORDER_STATUSES: OrderStatus[] = [
  ...PAID_ORDER_STATUSES,
  "ENTREGUE_A_RECEBER",
];

/**
 * A DATA DA COMISSÃO é ESTÁVEL: o pedido que passou por "Entregue · a
 * receber" conta no mês da ENTREGA — e continua contando ali quando virar
 * pago meses depois (senão a mesma venda pagaria comissão em dois meses).
 * Quem nunca passou por lá conta pela data do pagamento, como sempre.
 */
export function whereComissaoNoPeriodo(de: Date, ate: Date): Prisma.OrderWhereInput {
  return {
    OR: [
      { entregueAReceberEm: null, status: { in: PAID_ORDER_STATUSES }, paidAt: { gte: de, lte: ate } },
      { entregueAReceberEm: { gte: de, lte: ate }, status: { in: COMMISSION_ORDER_STATUSES } },
    ],
  };
}

/**
 * Vencimento da conta a receber da venda a prazo: a PREVISÃO combinada com a
 * cliente, quando a vendedora a registrou; sem ela, 30 dias da entrega.
 */
export function vencimentoDaVendaAPrazo(entregueEm: Date, previsao?: Date | null): Date {
  if (previsao) return previsao;
  return new Date(entregueEm.getTime() + PRAZO_ENTREGUE_A_RECEBER_DIAS * 86_400_000);
}

/** Teto da previsão: um ano depois da entrega — além disso é dedo errado. */
export const TETO_PREVISAO_DIAS = 365;

/**
 * Lê a previsão de recebimento que a vendedora digitou ("AAAA-MM-DD", o que
 * o campo de data manda). Vazio ou nulo = tirar a previsão (volta ao padrão
 * de 30 dias). Guardada ao MEIO-DIA em UTC (régua da RN-030: meia-noite UTC
 * é o dia anterior em São Paulo). Recusa data que não existe ("2026-02-30"),
 * anterior ao dia da entrega (receber antes de entregar não é previsão) e
 * mais de um ano depois dela.
 */
export function lerPrevisaoDeRecebimento(
  iso: string | null | undefined,
  entregueEm: Date
): { ok: true; data: Date | null } | { ok: false; erro: string } {
  const texto = (iso ?? "").trim();
  if (!texto) return { ok: true, data: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    return { ok: false, erro: "Data inválida — use o campo de data." };
  }
  const d = dataDoDia(texto);
  if (!d) return { ok: false, erro: "Essa data não existe no calendário." };
  const diaEntrega = diaSP(entregueEm);
  if (texto < diaEntrega) {
    return { ok: false, erro: "A previsão não pode ser antes do dia da entrega." };
  }
  const tetoMs = entregueEm.getTime() + TETO_PREVISAO_DIAS * 86_400_000;
  if (d.getTime() > tetoMs) {
    return { ok: false, erro: "A previsão não pode passar de um ano depois da entrega." };
  }
  return { ok: true, data: d };
}

/**
 * DATA DO DINHEIRO — decide em qual mês a venda entra.
 *
 * Faturamento é somado pela data em que o pedido virou PAGO (`Order.paidAt`),
 * NUNCA pela data em que o orçamento foi montado. Motivo: como o pedido só
 * entra na conta depois de pago, usar a data de criação fazia um mês já
 * fechado mudar de valor quando um orçamento antigo era pago em seguida.
 *
 * Orçamento montado em julho e pago em agosto = faturamento de AGOSTO,
 * igualzinho ao extrato do banco. Mês fechado nunca mais muda.
 *
 * `createdAt` continua valendo onde a pergunta é "quantos orçamentos foram
 * GERADOS no período" (denominador da conversão) — ali a data certa é a da
 * criação mesmo.
 */
export const CAMPO_DATA_FATURAMENTO = "paidAt" as const;

/**
 * QUEM PODE TRANSFERIR A VENDA (trocar o vendedor do pedido).
 *
 * Regra da loja: a vendedora transfere um pedido DELA para uma colega —
 * acontece muito (a cliente é da região da outra, a vendedora vai viajar,
 * o atendimento passou para outra pessoa). O que ela NUNCA pode é mexer no
 * pedido de outra pessoa: comissão dos outros não se toca.
 *
 * Gerente e admin transferem qualquer pedido da loja (é o papel deles).
 * Suporte não mexe em dinheiro.
 */
/**
 * VENDA DA LOJA ONLINE? A regra da comissão (RN-005) mora aqui, num lugar
 * só: venda que entra pela Nuvemshop não tem vendedora e não gera comissão.
 * (O estoque usa outro discriminador — `nuvemshopId` — porque a pergunta lá
 * é "a Nuvemshop é a dona do estoque DESTE pedido", não o canal da venda.)
 */
export function vendaOnline(o: { source?: string | null }): boolean {
  return o.source === "NUVEMSHOP";
}

export function podeTransferirVenda(
  user: { id: string; role: string },
  order: { sellerId: string | null; source?: string }
): boolean {
  // VENDA DA LOJA ONLINE não tem vendedora — E NÃO PODE GANHAR UMA (decisão
  // do dono, 28/08/2026, RN-005): ninguém atendeu, não gera comissão. Vale
  // para todo papel, admin incluído — atribuir aqui faria a venda entrar na
  // comissão e na meta de alguém que não a vendeu. (REMOVER uma vendedora
  // legada, atribuída antes da regra, é outra porta: só gerência, no PATCH.)
  if (vendaOnline(order)) return false;
  if (user.role === "SUPPORT") return false;
  if (user.role === "ADMIN" || user.role === "SUPERADMIN" || user.role === "MANAGER")
    return true;
  // Vendedora: SÓ o que é dela. Pedido sem dona é DA LOJA (RN-005: "não
  // existe desvio") — quem define a vendedora é a gerência (RN-006). A
  // permissão de assumir sem dona era letra morta (o escopo escondia esses
  // pedidos da vendedora), mas a chavinha pedidosVisaoTotal os tornou
  // visíveis — e visível + assumível seria a comissão da loja indo embora
  // em dois cliques (revisão 17/08/2026).
  return order.sellerId === user.id;
}

export const ORDER_STATUS_FLOW: OrderStatus[] = [
  "ORCAMENTO",
  "AGUARDANDO_PAGAMENTO",
  "ENTREGUE_A_RECEBER",
  "PAGO",
  "EM_PRODUCAO",
  "SEPARACAO",
  "ENVIADO",
  "ENTREGUE",
  "CANCELADO",
];

/**
 * O que fazer com o ESTOQUE ao cancelar um pedido.
 *
 * Regra pedida pelas lojas: ao cancelar, o vendedor escolhe se as peças
 * voltam ao catálogo ou não.
 *   • DEVOLVER — comportamento clássico: o livro de movimentos devolve
 *                exatamente o que o pedido segurou.
 *   • BAIXAR   — as peças NÃO voltam (perda/brinde/defeito): o estoque fica
 *                como está e o pedido é marcado stockWrittenOff, para um
 *                eventual reabrir não descontar as mesmas peças duas vezes.
 *   • NADA     — o pedido não estava segurando estoque; nada a decidir.
 */
export function resolveCancelStock(
  stockDeducted: boolean,
  restock: boolean | undefined
): "DEVOLVER" | "BAIXAR" | "NADA" {
  if (!stockDeducted) return "NADA";
  // sem resposta explícita, vale o comportamento histórico: devolver
  return restock === false ? "BAIXAR" : "DEVOLVER";
}

/**
 * O que fazer com o estoque ao REABRIR um pedido cancelado (voltar para
 * qualquer etapa ativa). Se o cancelamento baixou as peças em definitivo
 * (stockWrittenOff), elas já estão fora do estoque — reabrir só "recola" a
 * baixa no pedido, sem descontar de novo (o líquido do livro de movimentos
 * do pedido continua positivo, então cancelar de novo devolvendo funciona).
 */
export function resolveReopenStock(
  stockDeducted: boolean,
  stockWrittenOff: boolean
): "DESCONTAR" | "REANEXAR" | "NADA" {
  if (stockDeducted) return "NADA"; // já está segurando
  return stockWrittenOff ? "REANEXAR" : "DESCONTAR";
}

export const paymentMethodLabel: Record<PaymentMethod, string> = {
  PIX: "PIX",
  CARTAO: "Cartão",
  BOLETO: "Boleto",
  CHEQUE: "Cheque",
  DINHEIRO: "Dinheiro",
  OUTRO: "Outro",
};

export type CartItemInput = {
  quantity: number;
  unitPrice: number;
};

export type OrderTotals = {
  subtotal: number;
  discount: number;
  surcharge: number;
  shippingFee: number;
  /** valor VENDIDO: produtos − desconto + acréscimo (o frete não entra) */
  netTotal: number;
  /** o que a cliente paga: valor vendido + frete */
  total: number;
  /**
   * CRÉDITO DE TROCA abatido (RN-074): o que de fato entrou, já limitado ao
   * valor do pedido — nunca existe pedido negativo por causa de crédito.
   */
  credito: number;
};

/**
 * Como o desconto/acréscimo foi digitado. Guardar isso importa: em
 * porcentagem o valor tem que se RECALCULAR quando as peças mudam ("10% de
 * desconto" continua 10% depois de adicionar uma blusa). Em reais, o valor
 * digitado é o que vale, aconteça o que acontecer com o carrinho.
 */
export type AjusteInput = {
  /** valor em reais (usado quando `pct` é null/undefined) */
  valor?: number;
  /** porcentagem (0 a 100) — quando vem, manda nela. A BASE depende do
   *  ajuste (ADR-013): acréscimo % incide sobre os produtos; desconto % é
   *  GLOBAL e incide sobre produtos + acréscimo. */
  pct?: number | null;
};

/** Resolve um ajuste (desconto ou acréscimo) para reais, sobre a BASE dada. */
export function valorDoAjuste(ajuste: AjusteInput | undefined, base: number): number {
  if (!ajuste) return 0;
  if (ajuste.pct != null) {
    const pct = Math.min(Math.max(ajuste.pct, 0), 100);
    return round2((base * pct) / 100);
  }
  return round2(Math.max(ajuste.valor ?? 0, 0));
}

/**
 * TOTAIS DO PEDIDO — e a separação que decide dinheiro no sistema inteiro.
 *
 *   valor vendido (netTotal) = produtos − desconto + acréscimo
 *   total a pagar            = valor vendido + frete
 *
 * O FRETE FICA DE FORA DO VALOR VENDIDO, e isso não é opção de configuração:
 * frete é dinheiro que atravessa a loja e vai para a transportadora. Somá-lo
 * inflava o faturamento e, pior, podia cair na comissão da vendedora —
 * remunerando ela por um serviço que não é venda. Deixando o frete fora da
 * estrutura, não existe jeito de configurar errado.
 *
 * A ORDEM DA CONTA é regra do dono (21/08/2026): o ACRÉSCIMO entra primeiro
 * (em % ele incide sobre os produtos) e o DESCONTO é GLOBAL — em % ele
 * incide sobre o total JÁ COM o acréscimo. Antes o 10% descontava só os
 * produtos e o acréscimo escapava do desconto, e a conta na tela não batia
 * com a que a lojista fazia de cabeça ("10% sobre o total").
 *
 * O desconto é limitado ao subtotal + acréscimo: nunca existe pedido de valor
 * negativo — 100% de desconto zera o pedido inteiro, acréscimo incluído.
 */
/**
 * FRETE GRÁTIS É MARCA EXPLÍCITA, NÃO FRETE ZERO (RN-099, 27/10/2026).
 *
 * Pedido do dono: "pode ser colocado pelo vendedor na tela de pedidos a opção
 * de frete grátis e isso sair no romaneio". Frete zero sozinho não diz nada
 * (retirada na loja, frete a combinar, pedido do catálogo que ainda não foi
 * cotado); a MARCA diz que a loja decidiu pagar o frete — e é só ela que o
 * romaneio destaca. As duas informações não podem discordar:
 *  - marcar grátis ZERA o frete (não existe "grátis por R$ 20");
 *  - informar um frete maior que zero DESMARCA (o número é a decisão mais
 *    recente — e a vendedora que digita R$ 20 não quer que o papel diga grátis).
 * Função pura: a porta do pedido (criação e edição) decide por aqui, e a tela
 * só mostra o que ela devolve.
 */
export function resolverFreteDoPedido(
  atual: { shippingFee: number; freteGratis: boolean },
  mudanca: { shippingFee?: number | null; freteGratis?: boolean | null }
): { shippingFee: number; freteGratis: boolean } {
  const feeInformado =
    typeof mudanca.shippingFee === "number" && Number.isFinite(mudanca.shippingFee);
  let shippingFee = round2(Math.max(feeInformado ? mudanca.shippingFee! : atual.shippingFee, 0));
  let freteGratis =
    typeof mudanca.freteGratis === "boolean" ? mudanca.freteGratis : atual.freteGratis;
  if (mudanca.freteGratis === true) {
    // a marca é a decisão desta mexida: zera o que vier junto ou o que havia
    shippingFee = 0;
  } else if (shippingFee > 0) {
    // frete com valor (digitado agora ou já gravado) não combina com a marca
    freteGratis = false;
  }
  return { shippingFee, freteGratis };
}

export function computeOrderTotals(
  items: CartItemInput[],
  discount: number | AjusteInput = 0,
  shippingFee = 0,
  surcharge: number | AjusteInput = 0,
  /**
   * RN-074 · crédito de troca da cliente abatido NESTE pedido. Entra DEPOIS
   * do desconto e do acréscimo e REDUZ o valor vendido: a diferença que a
   * troca devolveu à cliente é dinheiro que a loja não recebeu — contado
   * como pagamento, a venda inflaria o faturamento e a comissão pelos R$ 12
   * que já tinham voltado para ela. Limitado ao valor do pedido.
   */
  credito = 0
): OrderTotals {
  const subtotal = round2(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0));

  const comoAjuste = (v: number | AjusteInput): AjusteInput =>
    typeof v === "number" ? { valor: v } : v;

  const safeSurcharge = valorDoAjuste(comoAjuste(surcharge), subtotal);
  // base do desconto = produtos + acréscimo (desconto global)
  const baseDesconto = round2(subtotal + safeSurcharge);
  const safeDiscount = Math.min(
    valorDoAjuste(comoAjuste(discount), baseDesconto),
    baseDesconto
  );
  const safeShipping = round2(Math.max(shippingFee, 0));

  const antesDoCredito = round2(subtotal - safeDiscount + safeSurcharge);
  const safeCredito = round2(Math.min(Math.max(credito, 0), Math.max(antesDoCredito, 0)));
  const netTotal = round2(antesDoCredito - safeCredito);
  return {
    subtotal,
    discount: safeDiscount,
    surcharge: safeSurcharge,
    shippingFee: safeShipping,
    netTotal,
    total: round2(netTotal + safeShipping),
    credito: safeCredito,
  };
}

/**
 * ATALHO "FECHAR POR": a vendedora digita o total final ("faz por 5.000
 * redondo") e o sistema descobre sozinho se aquilo é desconto ou acréscimo.
 *
 * O valor digitado é o TOTAL A PAGAR (é o que a cliente ouve), então o frete
 * sai da conta antes de comparar com o subtotal.
 */
export function ajusteParaFecharPor(
  subtotal: number,
  totalDesejado: number,
  shippingFee = 0
): { discount: number; surcharge: number } {
  const alvo = round2(Math.max(totalDesejado, 0) - Math.max(shippingFee, 0));
  const diferenca = round2(alvo - subtotal);
  if (diferenca < 0) return { discount: Math.min(-diferenca, subtotal), surcharge: 0 };
  return { discount: 0, surcharge: diferenca };
}

/**
 * CAMPO DO DINHEIRO — qual coluna do pedido é "faturamento".
 *
 * Toda soma de faturamento usa `netTotal` (valor vendido), NUNCA `total`:
 * `total` inclui o frete, que é dinheiro da transportadora passando pela
 * loja. Somar `total` inflava Dashboard, Relatórios, Inteligência, Comissões
 * e o painel da plataforma com dinheiro que não é venda.
 *
 * `total` continua sendo o valor certo para COBRAR (Pix, PDF, nota) — é o
 * que a cliente paga.
 */
export const CAMPO_VALOR_FATURAMENTO = "netTotal" as const;

/** Preço unitário conforme o tipo de cliente e a quantidade mínima de atacado. */
export function unitPriceFor(
  product: { retailPrice: number; wholesalePrice: number; minQuantity: number },
  quantity: number,
  wholesaleCustomer: boolean
): number {
  if (
    product.wholesalePrice > 0 &&
    (wholesaleCustomer || quantity >= product.minQuantity) &&
    product.minQuantity > 1
  ) {
    return quantity >= product.minQuantity || wholesaleCustomer
      ? product.wholesalePrice
      : product.retailPrice;
  }
  if (product.wholesalePrice > 0 && wholesaleCustomer) {
    return product.wholesalePrice;
  }
  return product.retailPrice;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Formata o número do pedido: #0042 */
export function orderNumber(n: number): string {
  return `#${String(n).padStart(4, "0")}`;
}

/**
 * Preço que o CATÁLOGO PÚBLICO mostra e cobra, conforme a escolha da loja
 * em Personalizar catálogo. Fonte única: a vitrine e o pedido gerado por
 * ela têm que usar exatamente este valor, senão a cliente vê um preço e
 * recebe outro na confirmação.
 *
 * ATACADO cai pro varejo quando a peça não tem preço de atacado — melhor
 * mostrar o preço certo do que zero.
 */
export function catalogPrice(
  product: { retailPrice: number; wholesalePrice: number },
  modo: string | null | undefined
): number {
  return modo === "ATACADO" && product.wholesalePrice > 0
    ? product.wholesalePrice
    : product.retailPrice;
}

/**
 * O PREÇO QUE O SISTEMA SUGERE AO ACRESCENTAR UMA PEÇA NUM PEDIDO (RN-041).
 *
 * Existia em TRÊS lugares com TRÊS regras diferentes (achado de 01/09/2026):
 * a tela de montar pedido usava atacado; a de acrescentar peça num pedido
 * existente usava `catalogPrice(p, order.priceMode)` — e `priceMode` é NULO em
 * quase todo pedido, então caía no VAREJO; e a listinha de busca dessa mesma
 * tela mostrava ATACADO. Ou seja: dentro da mesma tela, a lojista via
 * R$ 80,00 na lista e a linha entrava com R$ 100,00. Como o `unitPrice` que a
 * tela manda é o que vira o pedido, isso é dinheiro cobrado errado.
 *
 * A regra é a ORIGEM do pedido, nunca um carimbo só:
 *  • veio por um LINK DE TABELA (RN-018) → a tabela dele manda;
 *  • veio da LOJA ONLINE (Nuvemshop) → varejo, que é o preço de lá;
 *  • veio do CATÁLOGO da loja → a tabela que o catálogo mostra
 *    (`Company.catalogPriceMode`);
 *  • montado na MÃO pela vendedora → atacado (aqui é loja de atacado, e quem
 *    monta pedido na mão está atendendo lojista) — é o que a tela de montar
 *    pedido sempre fez.
 * E o desconto do link de campanha (RN-040) entra por cima, em qualquer caso.
 *
 * O QUE FICA COMO ESTÁ, POR DECISÃO DO DONO (01/09/2026): hoje nada carimba
 * MANUAL — `Order.source` nasce "CATALOGO" por default —, então o pedido
 * montado à mão cai na tabela do CATÁLOGO da loja. Para loja de atacado isso
 * já bate com a tela de montar pedido; para loja com o catálogo em varejo, a
 * tela de montar sugere atacado e esta aqui sugere varejo. Carimbar MANUAL
 * resolveria, mas mexe em relatório de origem de pedidos antigos e pede
 * backfill — e o valor continua editável na tela antes de salvar.
 *
 * Por que não simplesmente carimbar `priceMode` em todo pedido: ele NÃO é só
 * informação de preço — a porta única do Financeiro (RN-033) escolhe a
 * categoria da receita por ele. Carimbar mudaria a venda do catálogo de loja
 * VAREJO de "Venda atacado" para "Venda varejo" no meio do ano e quebraria a
 * linha do DRE (achado da revisão de 01/09/2026).
 */
export function precoSugeridoNoPedido(
  produto: { retailPrice: number; wholesalePrice: number },
  pedido: {
    priceMode?: string | null;
    /** CATALOGO | NUVEMSHOP | MANUAL — de onde o pedido veio */
    source?: string | null;
    /** a tabela que o catálogo da loja mostra (só usada quando `source` é catálogo) */
    catalogPriceMode?: string | null;
    campaignDiscount?: number;
  } = {}
): number {
  const modo =
    pedido.priceMode ??
    (pedido.source === "NUVEMSHOP"
      ? "VAREJO"
      : pedido.source === "CATALOGO"
        ? (pedido.catalogPriceMode ?? "VAREJO")
        : "ATACADO");
  return precoComDesconto(catalogPrice(produto, modo), pedido.campaignDiscount ?? 0);
}

/**
 * RN-118 · O preço sugerido de UM TAMANHO: a mesma régua de cima
 * (`precoSugeridoNoPedido`), olhando o preço próprio do tamanho quando ele
 * existe. É o que as telas internas (Novo pedido, Editar itens, troca) usam
 * para a célula da grade — sugerir o preço do MODELO para o "Plus" que custa
 * mais era cobrar a menos sem ninguém ver.
 */
export function precoSugeridoDoTamanho(
  produto: { retailPrice: number; wholesalePrice: number },
  variacao: { retailPrice?: number | null; wholesalePrice?: number | null } | null | undefined,
  pedido: Parameters<typeof precoSugeridoNoPedido>[1] = {}
): number {
  return precoSugeridoNoPedido(precosDoTamanho(produto, variacao), pedido);
}

/**
 * A faixa de preço sugerido de uma peça, para o cartão da busca: com
 * tamanhos de preços diferentes ele diz "a partir de" o menor (RN-118).
 */
export function faixaDoSugerido(
  produto: {
    retailPrice: number;
    wholesalePrice: number;
    variants: readonly { retailPrice?: number | null; wholesalePrice?: number | null }[];
  },
  pedido: Parameters<typeof precoSugeridoNoPedido>[1] = {}
): { min: number; varia: boolean } {
  const precos = produto.variants.length
    ? produto.variants.map((v) => precoSugeridoDoTamanho(produto, v, pedido))
    : [precoSugeridoNoPedido(produto, pedido)];
  const min = Math.min(...precos);
  return { min, varia: precos.some((p) => Math.abs(p - min) >= 0.005) };
}

/* ---- QUAL COBRANÇA VIRA "PAGO" AO MARCAR NA MÃO (RN-047) --------------- */

/**
 * O mesmo pedido pode ter MAIS DE UMA cobrança pendente ao mesmo tempo, e
 * isso é normal: o pedido do catálogo já nasce com uma cobrança PIX, e a
 * vendedora ainda gera o QR do Mercado Pago ou o link da InfinitePay para
 * mandar no WhatsApp. São CAMINHOS ALTERNATIVOS do mesmo dinheiro — a cliente
 * paga por UM deles.
 *
 * Marcar o pedido como pago na mão confirmava TODAS. Um pedido de R$ 554,50
 * com duas cobranças passava a constar como R$ 1.109,00 recebidos, e a ficha
 * anunciava "pago a mais R$ 555,50" — dinheiro que nunca entrou (incidente
 * Jago Fitwear, pedido #0076, 03/09/2026). O caminho automático já acertava
 * isso desde a auditoria de 07/08/2026 ("confirmar todas escondia a
 * conciliação", em `settleOrderPaid`); o caminho da MÃO ficou para trás.
 *
 * A régua é a mesma da baixa da porta do Financeiro (RN-033): confirma **o
 * que FALTA**, uma cobrança só. As irmãs não somem — elas param de valer
 * (o QR/link não pode continuar pagável num pedido já pago) e a ficha as
 * mostra como cobrança não usada.
 */
export type CobrancaDoPedido = {
  id: string;
  status: string;
  amount: number;
  /** id no gateway: quem tem, tem dinheiro identificado do outro lado */
  mpPaymentId?: string | null;
  createdAt: Date;
};

export type DecisaoDaCobranca = {
  /** a cobrança que vira CONFIRMADO (null = o pedido já está coberto) */
  confirmar: string | null;
  /** valor a gravar nela — null quando o que ela já diz está certo */
  ajustarPara: number | null;
  /** as irmãs pendentes: param de valer, sem virar pagamento */
  invalidar: string[];
};

export function escolherCobrancaAConfirmar(
  cobrancas: CobrancaDoPedido[],
  total: number
): DecisaoDaCobranca {
  const pendentes = cobrancas.filter((c) => c.status === "PENDENTE");
  const jaPago = round2(
    cobrancas
      .filter((c) => c.status === "CONFIRMADO")
      .reduce((s, c) => s + c.amount, 0)
  );
  const falta = round2(total - jaPago);
  // já coberto (a cliente pagou pelo gateway antes de alguém mexer no status):
  // nada vira pagamento; as pendentes só param de valer
  if (falta <= 0.005)
    return { confirmar: null, ajustarPara: null, invalidar: pendentes.map((c) => c.id) };

  // QUAL delas: a cobrança SEM transação no gateway vem primeiro, e por dois
  // motivos que apontam para o mesmo lado. (1) É a verdade: se o dinheiro
  // tivesse entrado pelo gateway, o webhook já teria liquidado sozinho — quem
  // marca na mão recebeu por fora (Pix na chave, transferência, dinheiro).
  // (2) É o alarme: `settleOrderPaid` só grita "🚨 SEGUNDO pagamento" quando
  // ainda existe linha PENDENTE com aquele `mpPaymentId`; carimbar a do
  // gateway como paga faria a cliente pagar o QR depois e o dinheiro em
  // dobro entrar calado (achado da revisão, 03/09/2026).
  // Empatadas, vale a MAIS RECENTE — é o link que a vendedora acabou de
  // mandar para a cliente.
  const ordenadas = [...pendentes].sort((a, b) => {
    const ga = a.mpPaymentId ? 1 : 0;
    const gb = b.mpPaymentId ? 1 : 0;
    if (ga !== gb) return ga - gb;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
  const escolhida = ordenadas[0];
  if (!escolhida) return { confirmar: null, ajustarPara: null, invalidar: [] };

  // o valor gravado é o que FALTA. Cobrança com transação no gateway não se
  // reescreve: o número dela é o que o provedor tem, e mudá-lo quebraria a
  // conferência com o extrato do Mercado Pago / InfinitePay.
  const podeAjustar = !escolhida.mpPaymentId;
  const ajustarPara =
    podeAjustar && Math.abs(escolhida.amount - falta) > 0.005 ? falta : null;
  return {
    confirmar: escolhida.id,
    ajustarPara,
    invalidar: ordenadas.slice(1).map((c) => c.id),
  };
}
