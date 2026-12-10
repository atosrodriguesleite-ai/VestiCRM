import { RolarAteAqui } from "@/components/rolar-ate-aqui";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  FileText,
  MessageCircle,
  Truck,
  CreditCard,
  History,
  PackageCheck,
} from "lucide-react";
import { after } from "next/server";
import { requireUser } from "@/lib/auth";
import { isManagerUp, orderScope } from "@/lib/scope";
import {
  gravarRetratoDosItens,
  religarItensDoPedido,
  retratoCerto,
} from "@/lib/religar-itens";
import { db } from "@/lib/db";
import { baixasLiquidasDoPedido } from "@/lib/estoque-do-pedido";
import { brl, dateFull, dateShort, timeShort } from "@/lib/format";
import {
  orderStatusLabel,
  orderStatusColor,
  orderNumber,
  PAID_ORDER_STATUSES,
  vencimentoDaVendaAPrazo,
} from "@/lib/orders";
import { diaSP } from "@/lib/dia";
import { Card, Badge } from "@/components/ui";
import { StatusChanger } from "./status-changer";
import { StatusLive } from "./status-live";
import { CustomerEditor } from "./customer-editor";
import { ItemsEditor } from "./items-editor";
import { PaymentMethodChanger } from "./payment-method";
import { ShippingMethodChanger } from "./shipping-method";
import { DeleteOrder } from "./delete-order";
import { ResaleCatalog } from "./resale-catalog";
import {
  cardsDoPedido,
  categoriasDoPedido,
  lerPrecosDePeca,
  lerRegrasDeCategoria,
  pecasDoPedido,
  regrasDoPedido,
  valoresDasPecas,
} from "@/lib/revenda/precos";
import { CobrancaNfe } from "./cobranca-nfe";
import { resolverFiscalDoPedido } from "@/lib/bling";
import { avisoDePecasSemNcm } from "@/lib/fiscal-ncm";
import { explicarNatureza, tipoDaCompradora } from "@/lib/nfe-natureza";
import { acaoDaNota } from "@/lib/nfe-situacao";
import { EnvioFrete } from "./envio-frete";
import { TransferirVenda } from "./transferir-venda";
import { ValoresEditor } from "./valores-editor";
import { LinhaFreteGratis } from "@/components/pedido/frete-gratis";
import { ObservacoesEditor } from "./observacoes-editor";
import { DataDaVenda } from "./data-da-venda";
import { PrevisaoRecebimento } from "./previsao-recebimento";
import { podeTransferirVenda, vendaOnline } from "@/lib/orders";
import { EtiquetasDoPedido } from "./etiquetas-do-pedido";
import { STATUS_NA_FILA } from "@/lib/etiquetas/separacao-regra";
import { TrocasDoPedido } from "./trocas-do-pedido";
import {
  aceitaTroca,
  ajusteDasTrocasPorVariacao,
  linhasParaTroca,
  recusaDoCredito,
  saldoDeCredito,
} from "@/lib/troca/regra";
import { CreditoNoPedido } from "./credito-no-pedido";
import { podeRegistrarTroca } from "@/lib/troca/registrar";
import { variacoesSobEncomenda } from "@/lib/sob-encomenda";
import { categoriasSobEncomenda } from "@/lib/sob-encomenda-data";
import {
  INICIO_DOS_EXTRAS,
  MARCA_DOS_EXTRAS,
  extrasDoPedido,
  pedidoMostraExtras,
  totalDeExtras,
} from "@/lib/pedido-extras";

export const dynamic = "force-dynamic";

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;

  // TUDO O QUE A TELA PRECISA, DE UMA VEZ SÓ (velocidade, 20/08/2026).
  //
  // Antes eram SEIS idas ao banco em fila indiana — conferir permissão,
  // religar itens, consertar retrato, ler o pedido, listar vendedores, ler as
  // conexões —, cada uma esperando a anterior terminar. Como o banco fica
  // longe (Neon), o que pesava não era a consulta (todas custam poucos
  // milissegundos) e sim a viagem: seis idas e voltas de rede antes de a
  // página começar a ser desenhada. Agora tudo sai junto, numa viagem só.
  //
  // Os CONSERTOS saíram da frente da tela sem atrasar a verdade: o retrato
  // certo (SKU/foto) é calculado aqui mesmo, em memória (`retratoCerto`), e
  // gravado depois da entrega (`after`). A única exceção é o item ÓRFÃO —
  // raro e barulhento —, tratado logo abaixo.
  const lerPedido = () =>
    db.order.findFirst({
      where: { id, ...orderScope(user) },
      include: {
          // o livro de crédito da cliente (RN-073): o saldo é a soma das linhas
          customer: { include: { creditos: { select: { valor: true } } } },
          seller: true,
          conversation: true,
          items: {
            include: {
              // RN-055: a informação fiscal da peça, para o aviso antes de emitir
              product: { select: { ncm: true, category: true, name: true } },
              variant: {
                select: {
                  stock: true,
                  // o que o conserto de retrato precisa para decidir o SKU e a
                  // foto certos — vem junto, sem consulta extra
                  sku: true,
                  color: true,
                  product: {
                    select: {
                      sku: true,
                      sobEncomenda: true,
                      category: true,
                      jueriId: true,
                      images: {
                        orderBy: { order: "asc" },
                        select: { id: true, color: true },
                      },
                    },
                  },
                },
              },
            },
          },
        payments: { orderBy: { createdAt: "asc" } },
        shipping: true,
        events: { orderBy: { createdAt: "desc" }, include: { user: true } },
        // RN-073: as trocas do pedido (bloco "Trocas") e o crédito da cliente
        // — na MESMA viagem ao banco (velocidade, 20/08/2026)
        trocas: { orderBy: { numero: "asc" }, include: { itens: true } },
      },
    });

  const [pedidoLido, sellers, mpConn, ipConn, blingConn, meConn, company] =
    await Promise.all([
      lerPedido(),
      db.user.findMany({
        // vendedor da venda: ativo e fora do perfil Suporte (não comercial) —
        // mesma régua que a API passou a aplicar
        where: { companyId: user.companyId, active: true, role: { not: "SUPPORT" } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      db.mercadoPagoConnection.findUnique({
        where: { companyId: user.companyId },
        select: { id: true },
      }),
      db.infinitePayConnection.findUnique({
        where: { companyId: user.companyId },
        select: { id: true },
      }),
      db.blingConnection.findUnique({
        where: { companyId: user.companyId },
        select: { id: true },
      }),
      db.melhorEnvioConnection.findUnique({
        where: { companyId: user.companyId },
        select: { id: true },
      }),
      db.company.findUnique({
        where: { id: user.companyId },
        select: { shippingEnabled: true, catalogPriceMode: true, etiquetasEnabled: true },
      }),
    ]);
  // A RÉGUA DE VISIBILIDADE CONTINUA VALENDO ANTES DE QUALQUER ESCRITA: a
  // consulta acima já filtra por `orderScope`, e nada foi gravado até aqui —
  // a vendedora que abre a URL do pedido de uma colega cai no 404 sem
  // disparar conserto nenhum, como antes.
  if (!pedidoLido) notFound();
  // `let` porque o caso raro abaixo relê o pedido depois de religar os itens
  let order = pedidoLido;

  // CASO RARO — PEÇA REIMPORTADA (incidente Toque Leve, 30/07/2026): o item
  // ficou sem ponteiro para a variação. Este conserto NÃO pode esperar o
  // `after`: sem o vínculo a tela mostra "estoque 0" e o aviso âmbar manda a
  // vendedora APAGAR a linha — conselho destrutivo, e falso. Então religa
  // agora e relê. Custa duas idas ao banco, mas só no pedido quebrado; o
  // pedido normal (a esmagadora maioria) não paga nada por isso.
  if (order.items.some((i) => !i.variantId)) {
    const religados = await religarItensDoPedido(id, user.companyId).catch(() => 0);
    if (religados > 0) order = (await lerPedido()) ?? order;
  }

  // O retrato certo, aplicado NA TELA (o banco recebe depois, no `after`):
  // pedido antigo do catálogo gravou o SKU e a foto da 1ª variação em vez da
  // cor escolhida (incidente Entre Linhas, 04/08/2026).
  const itensParaGravar = order.items.map((i) => ({
    id: i.id,
    sku: i.sku,
    imageUrl: i.imageUrl,
    variant: i.variant,
  }));
  for (const item of order.items) {
    const certo = retratoCerto(item);
    if (certo.sku !== undefined) item.sku = certo.sku;
    if (certo.imageUrl !== undefined) item.imageUrl = certo.imageUrl;
  }
  // ...e a gravação acontece DEPOIS de a página ser entregue: a pessoa já
  // está lendo a tela certa enquanto o banco se atualiza atrás.
  after(async () => {
    await gravarRetratoDosItens(itensParaGravar, id, user.companyId).catch(() => 0);
  });

  // VISÃO TOTAL EDITA, COM REGISTRO (decisão do dono, 18/08/2026): a
  // vendedora com a chavinha pedidosVisaoTotal altera pedido de colega/da
  // loja, e toda mexida fica no histórico do pedido — o aviso âmbar abaixo
  // diz isso a ela. Comissão continua intocável: transferir venda é régua
  // própria. Não existe mais estado "só leitura" nesta tela: vendedora SEM
  // a chavinha nem chega aqui (o orderScope esconde o pedido → 404).
  const pedidoDeColega = user.role === "SELLER" && order.sellerId !== user.id;
  // RN-073: as peças do pedido agrupadas por variação, com o que já voltou
  // em trocas anteriores (teto do que ainda pode voltar)
  const linhasDaTroca = linhasParaTroca(order.items, order.trocas);

  // peças que o pedido de fato SEGURA, pelo livro (reserva parcial segurou
  // menos do que o pedido diz) — o mesmo número do Inventário (RN-050)
  const pedidas = order.items.reduce((s, i) => s + i.quantity, 0);
  const livroDoPedido = order.stockDeducted
    ? await baixasLiquidasDoPedido(db, order.id)
    : new Map<string, number>();
  // as peças do pedido que VENDEM SOB ENCOMENDA (RN-076): o editor de itens
  // deixa a quantidade passar do estoque sem chamar de extra
  const livres = variacoesSobEncomenda(
    order.items.flatMap((i) =>
      i.variantId && i.variant
        ? [{ id: i.variantId, product: i.variant.product }]
        : []
    ),
    await categoriasSobEncomenda(user.companyId)
  );
  const seguradas = [...livroDoPedido.values()].reduce((s, n) => s + n, 0);
  // RN-075 · PEÇAS EXTRAS: o que o pedido pede além do que segura — feitas
  // para este pedido, fora do estoque. Pela MESMA régua do selo da lista.
  const extrasPorPeca = pedidoMostraExtras({
    status: order.status,
    stockDeducted: order.stockDeducted,
    nuvemshopId: order.nuvemshopId,
    createdAt: order.createdAt,
    // o livro só é consultado de novo no caso raro (pedido antigo que
    // devolveu tudo): o líquido zerado não diz se houve movimento
    temMovimento:
      livroDoPedido.size > 0 ||
      (order.stockDeducted &&
        order.createdAt < INICIO_DOS_EXTRAS &&
        !!(await db.inventoryMovement.findFirst({ where: { orderId: order.id }, select: { id: true } }))),
  })
    ? extrasDoPedido(order.items, livroDoPedido, ajusteDasTrocasPorVariacao(order.trocas))
    : new Map<string, number>();
  const extrasTotal = totalDeExtras(extrasPorPeca);
  // confirmado = a confecção vai fazer; sem a confirmação é falta de estoque
  // que alguém resolve com a cliente (o pedido do catálogo que entrou com
  // estoque a menos) — a ficha fala diferente das duas
  const extrasConfirmados =
    extrasTotal > 0 &&
    !!(await db.orderEvent.findFirst({
      where: { orderId: order.id, description: { startsWith: MARCA_DOS_EXTRAS } },
      select: { id: true },
    }));
  const extrasLista = [...extrasPorPeca].map(([variantId, n]) => {
    const item = order.items.find((i) => i.variantId === variantId);
    const rotulo = item
      ? `${item.name}${item.color || item.size ? ` · ${[item.color, item.size].filter(Boolean).join(" ")}` : ""}`
      : "peça";
    return `${rotulo}: ${n}`;
  });

  // RN-054/RN-055 · O QUE A NOTA VAI FAZER, DITO ANTES DE EMITIR. Sai da
  // MESMA função que a emissão usa, então nunca diverge do que vai acontecer.
  // Só com o Bling conectado e para quem pode emitir — o resto da equipe não
  // precisa ver configuração fiscal.
  // O aviso acompanha o BOTÃO de emitir, não a ausência de nota (16/09/2026):
  // a nota recusada pode virar nota nova, e é justamente aí que conferir a
  // natureza importa mais — foi corrigindo o cadastro da cliente que ela
  // MUDOU (cadastrar a inscrição estadual transforma a compradora em
  // contribuinte, RN-054). Com nota AUTORIZADA ou em andamento não há botão,
  // e aí as duas consultas seguem fora do caminho (revisão de performance).
  // RN-111: o DANFE simplificado é previsto para venda a consumidor final;
  // para a empresa com inscrição estadual (RN-054) a tela avisa
  const compradoraContribuinte = tipoDaCompradora(order.customer) === "CONTRIBUINTE";
  const avisoFiscal =
    blingConn && isManagerUp(user) && acaoDaNota(order.nfeStatus).pode
      ? await (async () => {
          const f = await resolverFiscalDoPedido(user.companyId, order.items, order.customer);
          return {
            // o par cru: a frase tem que dizer a verdade para a loja que
            // cadastrou só um dos lados
            natureza: explicarNatureza(order.customer, f.naturezas),
            semNcm: avisoDePecasSemNcm(f.semNcm),
          };
        })()
      : null;

  // RN-109: a categoria de cada peça vem do cadastro de hoje; linha ×12 são 12 peças
  const pecasDaRevenda = order.items.map((i) => ({
    categoria: i.product?.category ?? null,
    pago: i.unitPrice,
    quantidade: i.quantity,
    productId: i.productId,
    nome: i.name,
    cor: i.color,
  }));

  return (
    <div className="max-w-5xl mx-auto">
      <Link
        href="/pedidos"
        className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-brand-600 mb-4 transition"
      >
        <ArrowLeft className="size-4" />
        Pedidos
      </Link>

      {/* enquanto espera o pagamento (Pix/cartão), a tela vira "Pago" sozinha
          quando o webhook confirmar — sem refresh na mão */}
      <StatusLive orderId={order.id} statusInicial={order.status} />

      <Card className="p-5 md:p-6 mb-4">
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-semibold tracking-tight">
                Pedido {orderNumber(order.number)}
              </h1>
              <Badge color={orderStatusColor[order.status]}>
                {orderStatusLabel[order.status]}
              </Badge>
              {/* veio por um link de tabela de preço: a lojista precisa saber
                  por que a peça saiu por outro valor */}
              {order.priceMode && (
                <Badge color={order.priceMode === "ATACADO" ? "#d97706" : "#0284c7"}>
                  {order.priceMode === "ATACADO" ? "Preço de atacado" : "Preço de varejo"}
                </Badge>
              )}
            </div>
            {/* data automática no dia a dia; o lápis é o caso à parte do
                lançamento retroativo (gerente+, auditado em OrderEvent) */}
            <DataDaVenda
              orderId={order.id}
              createdAt={order.createdAt.toISOString()}
              pago={(PAID_ORDER_STATUSES as readonly string[]).includes(order.status)}
              sellerName={order.seller?.name ?? null}
              podeEditar={isManagerUp(user)}
            />
            <CustomerEditor
              customerId={order.customerId}
              orderId={order.id}
              customer={{
                name: order.customer.name,
                phone: order.customer.phone,
                email: order.customer.email,
                cpf: order.customer.cpf,
                cnpj: order.customer.cnpj,
                stateRegistration: order.customer.stateRegistration,
                legalName: order.customer.legalName,
                zip: order.customer.zip,
                street: order.customer.street,
                streetNumber: order.customer.streetNumber,
                complement: order.customer.complement,
                district: order.customer.district,
                city: order.customer.city,
                state: order.customer.state,
                origin: order.customer.origin,
              }}
              sellerId={order.sellerId}
              sellers={sellers}
              vendaOnline={vendaOnline(order)}
              sellerName={order.seller?.name ?? null}
            />
          </div>
          <div className="flex flex-col gap-2 shrink-0">
            {/* transferir a venda: só aparece para quem pode (dona do pedido,
                gerente ou admin) — a regra vale no servidor também */}
            {podeTransferirVenda(user, order) && (
              <TransferirVenda
                orderId={order.id}
                sellerId={order.sellerId}
                sellers={sellers}
              />
            )}
            {/* abre o VISUALIZADOR do romaneio (página do app), não o PDF cru:
                no app instalado no celular, o PDF direto tomava a tela sem
                botão de voltar e a lojista tinha que fechar o app */}
            <Link
              href={`/pedidos/${order.id}/romaneio`}
              className="flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2.5 transition"
            >
              <FileText className="size-4" />
              Romaneio em PDF
            </Link>
            {/* módulo Etiquetas (RN-059): as etiquetas de embalagem só das
                peças deste pedido, já com a quantidade de cada linha */}
            {company?.etiquetasEnabled && (
              <EtiquetasDoPedido
                numero={orderNumber(order.number)}
                separar={(STATUS_NA_FILA as readonly string[]).includes(order.status) ? `/separacao/${order.id}` : null}
                itens={order.items
                  .filter((i) => i.variantId)
                  .map((i) => ({
                    variantId: i.variantId!,
                    rotulo: i.name,
                    detalhe: [i.color, i.size].filter(Boolean).join(" · ") || undefined,
                    quantidade: i.quantity,
                  }))}
              />
            )}
            {(PAID_ORDER_STATUSES as readonly string[]).includes(order.status) && (
              <ResaleCatalog
                orderId={order.id}
                customerName={order.customer.name}
                savedMarkup={order.customer.resaleMarkup}
                savedRound={order.customer.resaleRound}
                savedStoreName={order.customer.resaleStoreName}
                // RN-109: as peças deste pedido (a janela deriva as categorias) e
                // SÓ as regras lembradas que valem para ele — as outras não saem do servidor
                pecas={pecasDaRevenda}
                savedCategorias={regrasDoPedido(
                  lerRegrasDeCategoria(order.customer.resaleCategorias),
                  categoriasDoPedido(pecasDaRevenda)
                )}
                savedPecas={pecasDoPedido(
                  valoresDasPecas(lerPrecosDePeca(order.customer.resalePecas)),
                  cardsDoPedido(pecasDaRevenda)
                )}
              />
            )}
            {order.conversationId && (
              /* Abre DENTRO da conversa desta cliente (`?conv=`), não na
                 Central genérica: sem o id, a lojista caía na lista e tinha
                 que procurar a pessoa de novo (relato do dono, 21/09/2026).
                 É o mesmo caminho do sino, da Agenda e da ficha — e ele
                 também passa pela porteira da RN-049, então a loja que ainda
                 não conectou o WhatsApp vê a conversa em vez do convite. */
              <Link
                href={`/whatsapp?conv=${order.conversationId}`}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-gray-200 hover:border-emerald-300 text-gray-600 text-sm font-medium px-4 py-2.5 transition"
              >
                <MessageCircle className="size-4 text-emerald-500" />
                Ver conversa
              </Link>
            )}
            {isManagerUp(user) && (
              <DeleteOrder orderId={order.id} number={orderNumber(order.number)} />
            )}
          </div>
        </div>

        {/* PEÇAS SEGURADAS: a reserva não tem prazo — some do estoque no
            orçamento e só volta no cancelamento. Sem este aviso, orçamento
            esquecido vira peça sumida do estoque sem ninguém entender. */}
        {/* VENDA A PRAZO (RN-069): a peça SAIU com a cliente — a faixa de
            "reservadas, cancele para liberar" aqui mandaria a lojista cancelar
            um pedido já entregue para liberar peças que não estão na arara
            (achado da revisão). O que ela precisa saber é quando vence. */}
        {order.status === "ENTREGUE_A_RECEBER" && (
          <p className="mt-4 flex items-start gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5 text-xs text-orange-900">
            <PackageCheck className="mt-0.5 size-4 shrink-0" />
            <span className="flex flex-col">
              <span>
                <b>Entregue à cliente, a receber.</b> A mercadoria já saiu com ela
                {order.entregueAReceberEm ? ` em ${dateShort(order.entregueAReceberEm)}` : ""} e
                o pedido ainda não conta como venda — entra no faturamento quando
                virar <b>Pago</b>.
              </span>
              {order.entregueAReceberEm && (
                <PrevisaoRecebimento
                  orderId={order.id}
                  previsaoISO={
                    order.previsaoRecebimentoEm ? diaSP(order.previsaoRecebimentoEm) : null
                  }
                  padraoTexto={dateShort(vencimentoDaVendaAPrazo(order.entregueAReceberEm))}
                  podeEditar={user.role !== "SUPPORT"}
                />
              )}
            </span>
          </p>
        )}
        {order.stockDeducted &&
          !(PAID_ORDER_STATUSES as readonly string[]).includes(order.status) &&
          order.status !== "ENTREGUE_A_RECEBER" &&
          order.status !== "CANCELADO" && (
            <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber-100 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <PackageCheck className="mt-0.5 size-4 shrink-0" />
              <span>
                <b>
                  {seguradas} {seguradas === 1 ? "peça" : "peças"} reservadas
                </b>
                {/* reserva parcial (pediu 10, havia 4): o número é o do LIVRO, o
                    mesmo do Inventário — dizer 10 mandava a loja procurar 6
                    peças que nunca existiram (achado da revisão de dados) */}
                {seguradas !== pedidas && !extrasConfirmados && (
                  <> (o pedido tem {pedidas} — só {seguradas} estavam no estoque)</>
                )}
                {/* RN-075: a diferença tem nome — são as extras, logo abaixo */}
                {seguradas !== pedidas && extrasConfirmados && (
                  <> (as outras {extrasTotal} são extras, logo abaixo)</>
                )}{" "}
                para esta cliente — elas estão fora do estoque e não têm prazo
                para voltar. Se a venda não sair, <b>cancele o pedido</b> para
                liberar.
              </span>
            </p>
          )}
        {/* RN-075 · peças EXTRAS: sem estoque, feitas para este pedido. Ficam
            só anotadas — lançar a peça no estoque depois NÃO a segura para
            cá, e cancelar não a devolve (ela nunca saiu do estoque) */}
        {extrasTotal > 0 && extrasConfirmados && (
          <p className="mt-3 flex items-start gap-2 rounded-xl border border-violet-100 bg-violet-50 px-3 py-2.5 text-xs text-violet-800">
            <span className="shrink-0" aria-hidden>🧵</span>
            <span>
              <b>
                {extrasTotal} {extrasTotal === 1 ? "peça extra" : "peças extras"}
              </b>{" "}
              — sem estoque, feitas para este pedido ({extrasLista.join("; ")}).
              Quando ficarem prontas, vão <b>direto para o pacote da cliente</b>:
              não lance essas peças no estoque, senão elas ficam livres para
              outra venda.
            </span>
          </p>
        )}
        {extrasTotal > 0 && !extrasConfirmados && (
          <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-100 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
            <span className="shrink-0" aria-hidden>⚠️</span>
            <span>
              <b>
                {extrasTotal} {extrasTotal === 1 ? "peça sem estoque" : "peças sem estoque"}
              </b>{" "}
              ({extrasLista.join("; ")}) — o pedido entrou com o estoque a menos
              e ninguém confirmou extra. Produza, troque por outra peça ou
              combine com a cliente.
            </span>
          </p>
        )}

        <div className="mt-5 pt-5 border-t border-gray-50 min-w-0 overflow-hidden">
          <StatusChanger
            orderId={order.id}
            current={order.status}
            passouPorAReceber={order.entregueAReceberEm !== null}
          />
        </div>
        {pedidoDeColega && (
          <p className="mt-3 text-xs text-amber-600">
            ✍️ Pedido {order.seller ? "de outra vendedora" : "da loja"} — você
            pode editar, e cada alteração fica registrada no histórico com o
            seu nome.
          </p>
        )}
      </Card>

      <div className="grid md:grid-cols-3 gap-4">
        {/* COLUNA DA ESQUERDA: itens e trocas, um embaixo do outro. Eram dois
            itens de grade de 2 colunas cada, e o segundo (Trocas) não cabia na
            linha dos itens — descia para a linha seguinte e levava junto a
            coluna da direita (Cobrança e Nota, Envio), deixando um vazio ao
            lado dos itens (print do dono, 09/10/2026). */}
        <div className="md:col-span-2 min-w-0 space-y-4">
        {/* Itens */}
        {/* min-w-0: item de grid não encolhe sozinho — sem isso um nome de peça
            longo (ou a régua de status) faz o cartão passar da largura do
            celular e a tela inteira anda para o lado */}
        <Card className="p-5 min-w-0">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold">
              Itens do pedido
              {/* quem separa/confere precisa da conta total de peças de cara */}
              <span className="ml-2 text-xs font-normal text-gray-400">
                {order.items.length} {order.items.length === 1 ? "item" : "itens"} ·{" "}
                {order.items.reduce((a, i) => a + i.quantity, 0)}{" "}
                {order.items.reduce((a, i) => a + i.quantity, 0) === 1 ? "peça" : "peças"}
              </span>
            </h2>
            {order.status !== "CANCELADO" && order.trocas.length > 0 ? (
              // RN-073: depois da troca os itens são o retrato da venda
              <span className="text-[11px] text-gray-400 text-right max-w-[14rem]">
                Itens travados: o pedido tem troca registrada
              </span>
            ) : order.status !== "CANCELADO" && (
              <ItemsEditor
                orderId={order.id}
                // peça acrescentada depois segue o MESMO preço do pedido: a
                // regra é a ORIGEM dele (RN-041), não um carimbo só
                priceMode={order.priceMode}
                source={order.source}
                catalogPriceMode={company?.catalogPriceMode}
                campaignDiscount={order.campaignDiscount}
                discount={order.discount}
                shippingFee={order.shippingFee}
                surcharge={order.surcharge}
                creditoTroca={order.creditoTroca}
                alreadyPaid={order.stockDeducted}
                initialItems={order.items.map((i) => ({
                  productId: i.productId ?? "",
                  variantId: i.variantId ?? "",
                  name: i.name,
                  color: i.color ?? "",
                  size: i.size ?? "",
                  stock: i.variant?.stock ?? 0,
                  sobEncomenda: i.variantId ? livres.has(i.variantId) : false,
                  // o que ESTE pedido já segura da peça (RN-003): o `stock`
                  // acima é o disponível já sem isso — o editor soma de volta
                  segurado: i.variantId ? (livroDoPedido.get(i.variantId) ?? 0) : 0,
                  quantity: i.quantity,
                  unitPrice: i.unitPrice,
                }))}
              />
            )}
          </div>
          <ul className="divide-y divide-gray-50">
            {order.items.map((item) => (
              <li key={item.id} className="py-3 flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {item.imageUrl ? (
                  <img
                    src={item.imageUrl}
                    alt=""
                    className="size-12 rounded-xl object-cover bg-gray-50 shrink-0"
                  />
                ) : (
                  <div className="size-12 rounded-xl bg-gray-100 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate">{item.name}</p>
                  <p className="text-xs text-gray-400">
                    {[item.color, item.size].filter(Boolean).join(" · ")}
                    {item.sku ? ` · ${item.sku}` : ""}
                  </p>
                </div>
                <span className="text-xs text-gray-500 tabular-nums shrink-0">
                  {item.quantity} × {brl(item.unitPrice)}
                </span>
                <span className="text-sm font-semibold tabular-nums shrink-0 w-20 text-right">
                  {brl(item.total)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4 pt-4 border-t border-gray-100 space-y-1.5 text-sm">
            <div className="flex justify-between text-gray-500">
              <span>Total de peças</span>
              <span className="tabular-nums">
                {order.items.reduce((a, i) => a + i.quantity, 0)}
              </span>
            </div>
            <div className="flex justify-between text-gray-500">
              <span>Subtotal</span>
              <span className="tabular-nums">{brl(order.subtotal)}</span>
            </div>
            {/* ordem da conta (dono, 21/08/2026): acréscimo entra primeiro,
                o desconto — global, sobre o total com acréscimo — sai depois */}
            {order.surcharge > 0 && (
              <div className="flex justify-between text-emerald-600">
                <span>
                  Acréscimo
                  {order.surchargePct != null && (
                    <span className="ml-1 text-xs text-emerald-500">
                      ({String(order.surchargePct).replace(".", ",")}%)
                    </span>
                  )}
                </span>
                <span className="tabular-nums">+ {brl(order.surcharge)}</span>
              </div>
            )}
            {order.discount > 0 && (
              <div className="flex justify-between text-rose-500">
                <span>
                  Desconto
                  {order.discountPct != null && (
                    <span className="ml-1 text-xs text-rose-400">
                      ({String(order.discountPct).replace(".", ",")}%)
                    </span>
                  )}
                </span>
                <span className="tabular-nums">− {brl(order.discount)}</span>
              </div>
            )}
            {/* RN-074: o crédito de troca é desconto — sai antes do valor vendido */}
            {order.creditoTroca > 0 && (
              <div className="flex justify-between text-emerald-600">
                <span>Crédito de troca</span>
                <span className="tabular-nums">− {brl(order.creditoTroca)}</span>
              </div>
            )}
            {/*
              DOIS totais, de propósito: o de cima é o que a loja faturou (e a
              base da comissão); o de baixo é o que a cliente paga. Sem essa
              separação o frete voltaria a ser confundido com venda.
            */}
            <div className="flex justify-between border-t border-gray-100 pt-1.5 font-semibold">
              <span>Valor vendido</span>
              <span className="tabular-nums">{brl(order.netTotal)}</span>
            </div>
            {/* RN-099: a marca explícita de frete grátis — a mesma que o romaneio destaca */}
            {order.freteGratis && <LinhaFreteGratis />}
            {order.shippingFee > 0 && (
              <div className="flex justify-between text-gray-500">
                <span>Frete</span>
                <span className="tabular-nums">+ {brl(order.shippingFee)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-base pt-1">
              <span>Total a pagar</span>
              <span className="tabular-nums text-brand-700">
                {brl(order.total)}
              </span>
            </div>
            {order.shippingFee > 0 && (
              <p className="pt-1 text-[11px] leading-snug text-gray-400">
                O frete não entra no faturamento da loja nem na comissão da vendedora.
              </p>
            )}
          </div>
          <CreditoNoPedido
            orderId={order.id}
            saldoCliente={saldoDeCredito(order.customer.creditos)}
            abatido={order.creditoTroca}
            valorVendido={order.netTotal}
            podeMexer={!recusaDoCredito(order) && user.role !== "SUPPORT"}
            motivoBloqueio={recusaDoCredito(order) ?? (user.role === "SUPPORT" ? "Usar crédito é da equipe comercial." : null)}
          />
          <ValoresEditor
            orderId={order.id}
            subtotal={order.subtotal}
            discount={order.discount}
            discountPct={order.discountPct}
            surcharge={order.surcharge}
            surchargePct={order.surchargePct}
            shippingFee={order.shippingFee}
            freteGratis={order.freteGratis}
            vendaOnline={vendaOnline(order)}
            creditoTroca={order.creditoTroca}
            podeEditar={user.role !== "SUPPORT"}
            bloqueado={order.status === "CANCELADO"}
          />
          {/* O bilhete do pedido agora é EDITÁVEL: era só leitura, e o aviso
              que o "Colar pedido do WhatsApp" escreve ("está faltando…")
              ficava mentindo depois que a loja resolvia a falta. */}
          <ObservacoesEditor
            orderId={order.id}
            notes={order.notes}
            bloqueado={order.status === "CANCELADO"}
          />
        </Card>

        {/* TROCAS (RN-073): registro próprio, pendurado no pedido — o pedido
            não muda, o estoque anda pelo livro e a diferença fica aqui.
            Aparece sob os itens porque o assunto é a PEÇA. */}
        <Card className="p-5 min-w-0">
          <TrocasDoPedido
            orderId={order.id}
            numeroDoPedido={orderNumber(order.number)}
            linhas={linhasDaTroca}
            trocas={order.trocas.map((t) => ({
              id: t.id,
              numero: t.numero,
              createdAt: t.createdAt.toISOString(),
              registradaPorNome: t.registradaPorNome,
              motivo: t.motivo,
              freteCombinado: t.freteCombinado,
              valorVolta: t.valorVolta,
              valorSai: t.valorSai,
              diferenca: t.diferenca,
              resolucao: t.resolucao,
              resolvidaEm: t.resolvidaEm?.toISOString() ?? null,
              resolvidaPorNome: t.resolvidaPorNome,
              observacoes: t.observacoes,
              itens: t.itens.map((i) => ({
                sentido: i.sentido,
                name: i.name,
                color: i.color,
                size: i.size,
                quantity: i.quantity,
                unitPrice: i.unitPrice,
                destino: i.destino,
              })),
            }))}
            podeRegistrar={aceitaTroca(order.status) && podeRegistrarTroca(user)}
            // confirmar o acerto independe do status: a cobrança pendente de
            // um pedido depois cancelado ainda precisa de onde ser registrada
            podeAcertar={podeRegistrarTroca(user)}
            motivoBloqueio={
              !aceitaTroca(order.status)
                ? order.status === "CANCELADO"
                  ? "Pedido cancelado não tem o que trocar."
                  : (STATUS_NA_FILA as readonly string[]).includes(order.status)
                    ? "Troca só depois de enviado/entregue — se a peça já foi com a cliente, marque o pedido como entregue."
                    : "Troca só em pedido enviado ou entregue — antes disso, edite os itens."
                : !podeRegistrarTroca(user)
                  ? "Registrar troca é da equipe comercial."
                  : null
            }
            lojaOnline={Boolean(order.nuvemshopId)}
            preco={{
              priceMode: order.priceMode,
              source: order.source,
              catalogPriceMode: company?.catalogPriceMode,
              campaignDiscount: order.campaignDiscount,
            }}
            saldoCredito={saldoDeCredito(order.customer.creditos)}
          />
        </Card>
        </div>

        {/* min-w-0: mesma proteção do cartão de Itens — sem ela, o link da
            InfinitePay (comprido e sem espaços) alarga esta coluna além da
            tela do celular e a página inteira anda para o lado */}
        <div className="space-y-4 min-w-0">
          {/* Cobrança Pix automática + NF-e (aparece se a loja conectou) */}
          <CobrancaNfe
            orderId={order.id}
            total={order.total}
            isPaid={(PAID_ORDER_STATUSES as readonly string[]).includes(order.status)}
            isCancelled={order.status === "CANCELADO"}
            mpConnected={Boolean(mpConn)}
            ipConnected={Boolean(ipConn)}
            blingConnected={Boolean(blingConn)}
            canNfe={isManagerUp(user)}
            // RN-054/RN-055: o que a nota VAI fazer, dito antes de emitir —
            // nota fiscal não se desfaz com um clique
            avisoFiscal={avisoFiscal}
            compradoraContribuinte={compradoraContribuinte}
            nfe={{ status: order.nfeStatus, number: order.nfeNumber, url: order.nfeUrl }}
          />

          {/* Envio via Melhor Envio (módulo pago à parte + conexão da loja) */}
          {company?.shippingEnabled && meConn && (
            // âncora: a Separação manda para cá com "#envio" (RN-115)
            <div id="envio" className="scroll-mt-24">
            <RolarAteAqui id="envio" />
            <EnvioFrete
              orderId={order.id}
              customerName={order.customer.name}
              hasZip={(order.customer.zip ?? "").replace(/\D/g, "").length === 8}
              canBuy={isManagerUp(user)}
              isCancelled={order.status === "CANCELADO"}
              compradoraContribuinte={compradoraContribuinte}
              complementoDaCliente={order.customer.complement}
              // "você já mandou o link em ..." — sem isso duas pessoas mandam
              // de novo, porque o "Enviado!" some em 4 segundos
              jaEnviadoEm={(() => {
                const ev = order.events.find(
                  (e) => e.type === "ENVIO" && e.description.startsWith("Link de rastreio enviado")
                );
                return ev ? `${dateShort(ev.createdAt)} às ${timeShort(ev.createdAt)}` : null;
              })()}
              initialShipping={
                order.shipping
                  ? {
                      meOrderId: order.shipping.meOrderId,
                      meService: order.shipping.meService,
                      meCarrier: order.shipping.meCarrier,
                      mePrice: order.shipping.mePrice,
                      meStatus: order.shipping.meStatus,
                      labelUrl: order.shipping.labelUrl,
                      trackingCode: order.shipping.trackingCode,
                      weightKg: order.shipping.weightKg,
                      nfeKey: order.shipping.nfeKey,
                      previstoAte: order.shipping.previstoAte?.toISOString() ?? null,
                    }
                  : null
              }
            />
            </div>
          )}

          {/* Pagamento */}
          <Card className="p-5">
            <h2 className="font-semibold flex items-center gap-2 mb-3">
              <CreditCard className="size-4 text-brand-600" />
              Pagamento
            </h2>
            {order.payments.map((p) => (
              <div key={p.id} className="text-sm space-y-1.5">
                <div className="flex justify-between items-center gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <PaymentMethodChanger orderId={order.id} current={p.method} />
                    {/* como a cliente pagou de verdade: 6x no cartão vira "6x"
                        aqui, sem ninguém digitar (vem da confirmação) */}
                    {p.installments && p.installments > 1 && (
                      <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700">
                        {p.installments}x
                      </span>
                    )}
                  </div>
                  <span className="font-semibold tabular-nums">
                    {brl(p.amount)}
                  </span>
                </div>
                {/* Cobrança pendente em pedido JÁ PAGO é o caminho que a
                    cliente não usou (o QR que sobrou quando ela pagou pelo
                    link, ou vice-versa) — dizer "Pendente" ali faria a loja
                    procurar um dinheiro que não falta (RN-047) */}
                {(() => {
                  const pedidoPago = (PAID_ORDER_STATUSES as readonly string[]).includes(
                    order.status
                  );
                  const naoUsada = p.status === "PENDENTE" && pedidoPago;
                  return (
                    <Badge
                      color={
                        p.status === "CONFIRMADO"
                          ? "#059669"
                          : p.status === "ESTORNADO"
                            ? "#e11d48"
                            : naoUsada
                              ? "#94a3b8"
                              : "#d97706"
                      }
                    >
                      {p.status === "CONFIRMADO"
                        ? `Pago ${p.paidAt ? dateShort(p.paidAt) : ""}`
                        : p.status === "ESTORNADO"
                          ? "Estornado"
                          : naoUsada
                            ? "Cobrança não usada"
                            : "Pendente"}
                    </Badge>
                  );
                })()}
              </div>
            ))}
            {/* Valor editado DEPOIS do pagamento (frete/desconto): o pago
                confirmado é história e não se reescreve — então a diferença
                tem que ser DITA aqui, senão "Pago R$ 535" com total R$ 571
                parecia que o ajuste não pegou (relato Entre Linhas, 02/09) */}
            {(() => {
              const pagoConfirmado = order.payments
                .filter((p) => p.status === "CONFIRMADO")
                .reduce((s, p) => s + p.amount, 0);
              const diferenca = Math.round((order.total - pagoConfirmado) * 100) / 100;
              if (pagoConfirmado <= 0 || Math.abs(diferenca) < 0.01) return null;
              return (
                <div className="mt-3 pt-3 border-t border-gray-100 text-sm space-y-1">
                  <div className="flex justify-between text-gray-500">
                    <span>Total a pagar (com os ajustes)</span>
                    <span className="tabular-nums">{brl(order.total)}</span>
                  </div>
                  {diferenca > 0 ? (
                    <div className="flex justify-between font-semibold text-amber-700">
                      <span>⚠️ Falta cobrar</span>
                      <span className="tabular-nums">{brl(diferenca)}</span>
                    </div>
                  ) : (
                    <div className="flex justify-between font-semibold text-sky-700">
                      <span>Pago a mais (combinar devolução/crédito)</span>
                      <span className="tabular-nums">{brl(-diferenca)}</span>
                    </div>
                  )}
                </div>
              );
            })()}
          </Card>

          {/* Frete */}
          <Card className="p-5">
            <h2 className="font-semibold flex items-center gap-2 mb-3">
              <Truck className="size-4 text-brand-600" />
              Entrega
              <Badge
                color={
                  order.status === "ENTREGUE" || order.shipping?.deliveredAt
                    ? "#059669"
                    : order.status === "CANCELADO"
                      ? "#94a3b8"
                      : "#d97706"
                }
              >
                {order.status === "ENTREGUE" || order.shipping?.deliveredAt
                  ? "Concluída"
                  : order.status === "CANCELADO"
                    ? "Cancelada"
                    : "Pendente"}
              </Badge>
            </h2>
            <div className="text-sm space-y-1 text-gray-500">
              <p>
                {[order.shipping?.city, order.shipping?.state]
                  .filter(Boolean)
                  .join("/") || "Endereço a definir"}
              </p>
              {/* meio de envio: seletor da lista cadastrada pela loja */}
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-xs font-medium text-gray-400 shrink-0">Meio de envio</span>
                <div className="min-w-0 max-w-[62%]">
                  <ShippingMethodChanger
                    orderId={order.id}
                    current={order.shipping?.method ?? null}
                    canManage
                  />
                </div>
              </div>
              {order.shipping?.trackingCode && (
                <p className="font-mono text-xs bg-gray-50 rounded-lg px-2 py-1">
                  {order.shipping.trackingCode}
                </p>
              )}
              {order.shipping?.shippedAt && (
                <p className="text-xs">
                  Enviado em {dateFull(order.shipping.shippedAt)}
                </p>
              )}
              {order.shipping?.deliveredAt && (
                <p className="text-xs text-emerald-600">
                  Entregue em {dateFull(order.shipping.deliveredAt)}
                </p>
              )}
            </div>
          </Card>

          {/* Timeline */}
          <Card className="p-5">
            <h2 className="font-semibold flex items-center gap-2 mb-3">
              <History className="size-4 text-brand-600" />
              Histórico
            </h2>
            <ul className="space-y-3">
              {order.events.map((e) => (
                <li key={e.id} className="flex gap-2.5">
                  <span className="size-2 rounded-full bg-brand-300 mt-1.5 shrink-0" />
                  <div>
                    <p className="text-xs text-gray-600 leading-snug">
                      {e.description}
                    </p>
                    <p className="text-[10px] text-gray-400">
                      {dateShort(e.createdAt)} {timeShort(e.createdAt)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
