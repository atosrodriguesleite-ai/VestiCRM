import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, AuthError, type SessionUser } from "@/lib/auth";
import { isManagerUp, orderScope } from "@/lib/scope";
import { orderNumber } from "@/lib/orders";
import { dadosDeEnvio, nomeParaDocumentos } from "@/lib/dados-envio";
import { abrirXmlDaConsulta, baixarXmlDaNfe, consultarNfe } from "@/lib/bling";
import {
  meCalculate,
  meBuyShipment,
  meTracking,
  mePrintUrl,
  meRetomarEtiqueta,
  meCancel,
  pesoDoPedidoKg,
  volumesDoEnvio,
} from "@/lib/melhorenvio";
import { aplicarRastreio, novoCodigoPublico } from "@/lib/rastreio";
import { normalizarPrazoDias } from "@/lib/envios/painel";
import { tomarTravaDaCompra, soltarTravaDaCompra } from "@/lib/envios/trava-da-compra";
import {
  lerMedidasPorCategoria,
  montarPacote,
  pilhasDosItens,
} from "@/lib/envios/pacote";
import {
  cancelarEtiquetaSemQuebrar,
  registrarEtiquetaSemQuebrar,
} from "@/lib/financeiro/porta-vendas";

/**
 * Frete do pedido via Melhor Envio (módulo Envios, gated por loja).
 * GET  → situação do envio (atualiza o rastreio na hora)
 * POST → { action: "cotar" | "comprar" | "etiqueta" | "cancelar" }
 * Cotar é livre; comprar/cancelar mexem com dinheiro → gerente/admin.
 */

// a compra faz até 6 chamadas externas em sequência (1 no Bling para
// confirmar a nota + 5 no Melhor Envio). Timeout curto aqui é perigoso: se
// estourar DEPOIS do checkout, o saldo já saiu e o retry compraria outra
// etiqueta — a folga existe para o `upsert` sempre alcançar o meOrderId.
// a compra pode somar mais de dez idas de até 15 s ao Melhor Envio (carrinho,
// listar e limpar a sobra, carrinho de novo, XML da nota, carrinho, pagar,
// gerar, imprimir): cortada depois do pagamento, a etiqueta ficaria paga sem
// registro aqui. A trava da compra (`MS_DA_TRAVA`) é MAIOR que este teto
export const maxDuration = 300;

async function carregarPedido(user: SessionUser, orderId: string) {
  const userCompanyId = user.companyId;
  const [company, conn, order] = await Promise.all([
    db.company.findUnique({
      where: { id: userCompanyId },
      select: { shippingEnabled: true },
    }),
    db.melhorEnvioConnection.findUnique({ where: { companyId: userCompanyId } }),
    db.order.findFirst({
      where: { id: orderId, ...orderScope(user) },
      include: {
        customer: true,
        shipping: true,
        items: {
          include: { product: { select: { weightGrams: true, category: true, name: true } } },
        },
      },
    }),
  ]);
  return { company, conn, order };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const { company, conn, order } = await carregarPedido(user, id);
    if (!order)
      return NextResponse.json({ error: "Pedido não encontrado" }, { status: 404 });
    if (!company?.shippingEnabled)
      return NextResponse.json({ error: "Módulo Envios não contratado." }, { status: 403 });

    let ship = order.shipping;
    // rastreio ao vivo: consulta o ME, guarda o que mudou e FAZ O PEDIDO
    // ANDAR (postado → Enviado, chegou → Entregue) — mesma régua da
    // varredura de carona, em lib/rastreio.ts (fonte única).
    if (ship?.meOrderId && conn && ship.meStatus !== "CANCELADO") {
      const t = await meTracking(user.companyId, ship.meOrderId).catch(() => null);
      if (t) {
        const atualizado = await aplicarRastreio({
          companyId: user.companyId,
          envio: ship,
          tracking: t,
        });
        ship = { ...ship, ...atualizado };
      }
    }
    return NextResponse.json({ connected: Boolean(conn), shipping: ship });
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}

const postSchema = z.object({
  action: z.enum(["cotar", "comprar", "gerar", "etiqueta", "cancelar"]),
  serviceId: z.number().int().positive().optional(),
  service: z.string().max(60).optional(),
  carrier: z.string().max(60).optional(),
  // VOLUMES REAIS do pacote (medidos na fita, pesados na balança): no
  // atacado a caixa muda a cada pedido (às vezes é saco) e pedido grande vai
  // em mais de um volume. Sem eles vale o automático (peso das peças + caixa
  // padrão da loja). Tetos = limites do Melhor Envio (150 cm/150 kg).
  volumes: z
    .array(
      z.object({
        pesoKg: z.number().positive().max(150),
        alturaCm: z.number().positive().max(150),
        larguraCm: z.number().positive().max(150),
        comprimentoCm: z.number().positive().max(150),
      })
    )
    .min(1)
    .max(8)
    .optional(),
  // VALOR SEGURADO da carga: padrão = valor das peças; a loja pode reduzir
  // (barateia o frete). Com NF-e a escolha some: transportadora confere o
  // seguro contra o valor da nota — divergir é recusa/ajuste.
  seguroValor: z.number().min(0).max(1_000_000).optional(),
  // saída de emergência: comprar com declaração de conteúdo mesmo com nota no
  // pedido (Bling fora do ar, nota que sumiu de lá). É escolha da loja, nunca
  // do sistema — despachar com o documento errado é problema fiscal dela.
  semNota: z.boolean().optional(),
  // PRAZO PROMETIDO da cotação aceita, em dias úteis (RN-102): a tela manda
  // o número que o Melhor Envio devolveu para o serviço escolhido — a mesma
  // régua do seguro e do nome do serviço, presos à cotação que a pessoa viu.
  // É informação, não trava: número torto vira "sem prazo"
  // (`normalizarPrazoDias`), NUNCA recusa a compra da etiqueta.
  prazoDias: z.number().optional(),
  // "Observações para a transportadora" (portão, ponto de referência). Vazia
  // e com o complemento encurtado, vai o complemento completo — a régua
  // `observacaoDaEtiqueta` corta no teto.
  observacao: z.string().max(500).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success)
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    const { action } = parsed.data;

    const { company, conn, order } = await carregarPedido(user, id);
    if (!order)
      return NextResponse.json({ error: "Pedido não encontrado" }, { status: 404 });
    if (!company?.shippingEnabled)
      return NextResponse.json({ error: "Módulo Envios não contratado." }, { status: 403 });
    if (!conn)
      return NextResponse.json(
        { error: "Conecte o Melhor Envio em Configurações." },
        { status: 409 }
      );

    const destZip = (order.customer.zip ?? "").replace(/\D/g, "");
    // volumes medidos (quando informados) mandam; senão o automático de sempre
    const volumes = parsed.data.volumes;
    const pesoAutomaticoKg = pesoDoPedidoKg(order.items, conn);
    const pesoKg = volumes
      ? Math.round(volumes.reduce((s, v) => s + v.pesoKg, 0) * 1000) / 1000
      : pesoAutomaticoKg;
    // PACOTE MONTADO PELAS CATEGORIAS (RN-019): sem medidas da lojista, o
    // automático empilha as peças pelas medidas de 1 peça de cada categoria
    // — a caixa padrão (mesmo tamanho para 5 ou 50 peças) fica só de reserva,
    // para quem não cadastrou as medidas. Cotação e compra usam O MESMO
    // cálculo: etiqueta com medida diferente da cotada vira ajuste de valor.
    // Só nas ações que declaram volumes — etiqueta/cancelar não pagam a conta.
    const cotaOuCompra = action === "cotar" || action === "comprar";
    const pilhas = cotaOuCompra && !volumes ? pilhasDosItens(order.items) : null;
    const pacoteCalculado = pilhas
      ? montarPacote(pilhas, lerMedidasPorCategoria(conn.categoryDims), pesoAutomaticoKg)
      : null;
    const volumesEfetivos = volumes ?? pacoteCalculado ?? undefined;
    // valor segurado: padrão = valor das peças (sem frete); a loja pode
    // reduzir — MAS com NF-e o valor da nota manda (transportadora confere)
    const valorPecas = Math.max(0, order.subtotal - order.discount);
    const notaAtiva = order.nfeStatus === "AUTORIZADA" && Boolean(order.nfeKey);
    // com NF-e o seguro é o VALOR DA NOTA, que é o valor vendido (Σ itens =
    // netTotal, com acréscimo e o crédito de troca — RN-074): a transportadora
    // confere o seguro contra a nota
    const seguro = notaAtiva ? Math.max(0, order.netTotal) : (parsed.data.seguroValor ?? valorPecas);

    if (action === "cotar") {
      if (destZip.length !== 8)
        return NextResponse.json(
          { error: "Cliente sem CEP válido. Preencha o endereço no cadastro do cliente." },
          { status: 409 }
        );
      const r = await meCalculate({
        companyId: user.companyId,
        toZip: destZip,
        weightKg: pesoKg,
        insuranceValue: seguro,
        volumes: volumesEfetivos,
      });
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
      // `recusadas` = quem não cotou E o porquê. A tela mostra — esconder
      // fazia parecer que o sistema só cota Correios.
      return NextResponse.json({
        quotes: r.quotes,
        recusadas: r.recusadas,
        weightKg: pesoKg,
        // referência para o aviso de peso suspeito da tela (balança x cadastro)
        pesoAutomaticoKg,
        // os volumes que a cotação DECLAROU (fonte única: vêm do meCalculate)
        // — a tela pré-preenche os campos com isto e a compra repete igual
        volumesUsados: r.pacotes,
        volumesManuais: Boolean(volumes),
        // o automático desta cotação foi MONTADO pelas medidas das categorias
        // (e não pela caixa padrão) — a tela conta isso à lojista
        pacotePorCategoria: Boolean(!volumes && pacoteCalculado),
        // seguro usado nesta cotação (travado no valor das peças com NF-e)
        seguroUsado: seguro,
        seguroTravado: notaAtiva,
        // a nota pode ter sido emitida DEPOIS de a tela abrir — a cotação
        // devolve a situação de agora para a promessa não mentir
        comNota: notaAtiva,
      });
    }

    if (action === "comprar") {
      if (!isManagerUp(user))
        return NextResponse.json(
          { error: "Só gerente ou admin podem comprar frete." },
          { status: 403 }
        );
      if (!parsed.data.serviceId)
        return NextResponse.json({ error: "Escolha um serviço de frete." }, { status: 400 });
      if (order.status === "CANCELADO")
        return NextResponse.json(
          { error: "Pedido cancelado não pode ter frete." },
          { status: 409 }
        );
      if (order.shipping?.meOrderId && order.shipping.meStatus !== "CANCELADO")
        return NextResponse.json(
          { error: "Este pedido já tem uma etiqueta comprada." },
          { status: 409 }
        );
      const c = order.customer;
      // OBRIGATÓRIOS DA ETIQUETA (pedido do dono, 17/08/2026): a etiqueta
      // sem bairro/telefone/documento era recusada pela transportadora DEPOIS
      // do débito. A régua vive em UM lugar (lib/dados-envio) — é a MESMA que
      // o link "Dados de envio" do chat usa para dizer "cadastro completo";
      // se divergissem, o chat diria completo e a compra recusaria (RN-024).
      const { faltando } = dadosDeEnvio(c);
      if (faltando.length)
        return NextResponse.json(
          {
            error: `Complete o cadastro do cliente (botão "Editar dados" no topo do pedido): falta ${faltando.join(", ")}.`,
          },
          { status: 409 }
        );
      if (!conn.fromZip || !conn.fromStreet || !conn.fromCity || !conn.fromState || !conn.fromName)
        return NextResponse.json(
          { error: "Complete o endereço do remetente em Configurações → Melhor Envio." },
          { status: 409 }
        );

      // NOTA: confere a situação REAL no Bling antes de gastar o saldo.
      // A nota pode ter sido cancelada no painel do Bling sem ninguém clicar
      // em "atualizar" aqui — e aí a etiqueta sairia apontando para uma nota
      // morta, com o dinheiro da carteira já debitado e sem volta.
      let chaveNfe: string | null = null;
      // o link do XML que a MESMA consulta devolve: segunda fonte, se a
      // transportadora exigir o arquivo e o documento do Bling falhar
      let xmlDaConsulta: string | null = null;
      const temNota = Boolean(
        order.nfeStatus === "AUTORIZADA" && order.nfeKey && order.nfeBlingId
      );
      if (temNota && !parsed.data.semNota) {
        const nota = await consultarNfe(user.companyId, order.nfeBlingId!).catch(() => ({
          ok: false as const,
          situacao: "EMITINDO",
        }));
        if (!nota.ok)
          return NextResponse.json(
            {
              error:
                "Não consegui confirmar a nota fiscal no Bling agora. Tente de novo em instantes — nada foi cobrado.",
              // Bling fora do ar não pode prender a etiqueta para sempre: a
              // loja decide seguir com declaração de conteúdo se quiser.
              podeSemNota: true,
            },
            { status: 502 }
          );
        if (nota.situacao !== "AUTORIZADA") {
          // só nota comprovadamente MORTA mexe no pedido. "EMITINDO" pode ser
          // situação desconhecida do Bling (o mapa cai nela por padrão) —
          // rebaixar uma nota autorizada por causa disso perderia a chave e
          // travaria a reemissão.
          if (nota.situacao === "CANCELADA" || nota.situacao === "REJEITADA") {
            await db.order.updateMany({
              where: { id: order.id, nfeBlingId: order.nfeBlingId },
              data: { nfeStatus: nota.situacao, nfeKey: null },
            });
          }
          return NextResponse.json(
            {
              error: `A nota fiscal deste pedido não está mais autorizada no Bling (situação: ${nota.situacao}). Confira a nota antes de comprar a etiqueta — nada foi cobrado.`,
              podeSemNota: true,
            },
            { status: 409 }
          );
        }
        chaveNfe = nota.chave ?? order.nfeKey;
        xmlDaConsulta = nota.xml ?? null;
      }

      // SEGURO PRESO À COTAÇÃO ACEITA: a tela manda o valor da última
      // cotação e é ELE que vale — recalcular aqui debitaria diferente do
      // preço confirmado no botão. Com NF-e o seguro TEM de ser o valor das
      // peças (a transportadora confere contra a nota): se a nota entrou, ou
      // o pedido mudou, DEPOIS da cotação, recusa e manda recotar.
      const seguroCompra = parsed.data.seguroValor ?? valorPecas;
      if (chaveNfe && Math.abs(seguroCompra - valorPecas) > 0.009) {
        return NextResponse.json(
          {
            error:
              "A nota fiscal entrou (ou o valor do pedido mudou) depois da cotação, e com NF-e o seguro precisa ser o valor das peças. Clique em \"cotar de novo\" e compre com o preço atualizado — nada foi cobrado.",
          },
          { status: 409 }
        );
      }

      // UMA COMPRA POR VEZ: duas abas (ou duas pessoas) comprando a etiqueta
      // do mesmo pedido pagariam duas. Com a trava na mão, a situação é
      // RELIDA — o pedido carregado lá em cima pode ser de antes de a outra
      // compra gravar a etiqueta dela.
      if (!(await tomarTravaDaCompra(order.id, user.companyId)))
        return NextResponse.json(
          {
            error:
              "Outra compra da etiqueta deste pedido está em andamento. Espere um minuto e recarregue a página — nada foi cobrado por este clique.",
          },
          { status: 409 }
        );
      try {
      const agora = await db.shipping.findUnique({
        where: { orderId: order.id },
        select: { meOrderId: true, meStatus: true },
      });
      if (agora?.meOrderId && agora.meStatus !== "CANCELADO")
        return NextResponse.json(
          { error: "Este pedido já tem uma etiqueta comprada." },
          { status: 409 }
        );
      const r = await meBuyShipment({
        companyId: user.companyId,
        serviceId: parsed.data.serviceId,
        from: {
          name: conn.fromName,
          cpf: conn.fromCpf,
          cnpj: conn.fromCnpj,
          phone: conn.fromPhone,
          email: conn.fromEmail,
          zip: conn.fromZip,
          street: conn.fromStreet,
          number: conn.fromNumber ?? "S/N",
          complement: conn.fromComplement,
          district: conn.fromDistrict,
          city: conn.fromCity,
          state: conn.fromState,
        },
        to: {
          // compra no CNPJ com razão social: o documento sai no nome que o
          // fisco conhece; a ficha segue no nome de quem conversa (RN-024)
          name: nomeParaDocumentos(c),
          cpf: c.cpf,
          cnpj: c.cnpj,
          stateRegistration: c.stateRegistration,
          phone: c.phone,
          email: c.email,
          zip: destZip,
          street: c.street!,
          number: c.streetNumber!,
          complement: c.complement,
          district: c.district,
          city: c.city!,
          state: c.state!,
        },
        items: order.items.map((i) => ({
          name: i.name, // snapshot do momento da venda
          quantity: i.quantity,
          unitPrice: i.unitPrice,
        })),
        weightKg: pesoKg,
        insuranceValue: seguroCompra,
        // os MESMOS volumes da cotação aceita — etiqueta comprada com medida
        // diferente da cotada vira ajuste de valor na transportadora
        volumes: volumesEfetivos,
        orderLabel: `Pedido ${orderNumber(order.number)}`,
        // Nota AUTORIZADA e CONFIRMADA no Bling → etiqueta com NF-e. Sem nota
        // → declaração de conteúdo, como sempre. A loja não escolhe nada: o
        // que manda é a nota existir de verdade, agora.
        nfeKey: chaveNfe,
        observacao: parsed.data.observacao,
        // só é chamada se a transportadora recusar pedindo o ARQUIVO XML da
        // nota (a Azul, em envio comercial): o XML autorizado vem do Bling
        // (as duas fontes do DANFE simplificado, RN-111)
        buscarXmlDaNota: async (chave) => {
          const doc = await baixarXmlDaNfe(user.companyId, chave);
          if (doc.ok) return doc;
          const daConsulta = await abrirXmlDaConsulta(xmlDaConsulta).catch(() => null);
          return daConsulta && daConsulta.includes(chave)
            ? { ok: true as const, xml: daConsulta }
            : { ok: false as const, error: doc.error };
        },
      });
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });

      // pago mas a etiqueta ainda não gerou: grava o meOrderId (status
      // GERANDO) para o retry RETOMAR a geração — não comprar de novo
      const meStatus = r.pendente ? "GERANDO" : "ETIQUETA";

      // MEMÓRIA DE EMBALAGEM (RN-019): grava os volumes que a etiqueta
      // DECLAROU (fonte única volumesDoEnvio — os mesmos da compra) e quantas
      // peças o pedido tinha. É daqui que o simulador de frete puxa "teve um
      // envio de X peças nessa caixa" — sem gravar, a medida real morria
      // junto com a etiqueta.
      const volumesDaEtiqueta = JSON.stringify(
        volumesDoEnvio(volumesEfetivos, pesoKg, conn)
      );
      const pecasDoPedido = order.items.reduce((s, i) => s + i.quantity, 0);

      // MEIO DE ENVIO preenchido pela etiqueta comprada ("Correios PAC"): a
      // vendedora contratou o frete aqui dentro, não faz sentido ela ainda
      // ter que escolher "meio de envio" na mão (pedido do dono, 14/08/2026)
      const meioDeEnvio =
        [parsed.data.carrier, parsed.data.service].filter(Boolean).join(" ").trim() ||
        "Melhor Envio";
      // código do link público de rastreio — nasce com a etiqueta e não muda
      const publicCode = order.shipping?.publicCode ?? novoCodigoPublico();

      const ship = await db.shipping.upsert({
        where: { orderId: order.id },
        update: {
          // NÃO pisa em escolha manual: se a lojista já tinha marcado o meio
          // de envio, o dela vence — a etiqueta só preenche o que está vazio
          ...(order.shipping?.method?.trim() ? {} : { method: meioDeEnvio }),
          publicCode,
          trackedAt: null, // envio novo entra na frente da fila da varredura
          meOrderId: r.meOrderId,
          meService: parsed.data.service ?? null,
          meCarrier: parsed.data.carrier ?? null,
          mePrice: r.price,
          meStatus,
          labelUrl: r.labelUrl,
          weightKg: pesoKg,
          volumesJson: volumesDaEtiqueta,
          pieces: pecasDoPedido,
          meCompradoEm: new Date(),
          // o prazo da cotação aceita; a previsão nasce na postagem (RN-102).
          // Etiqueta nova apaga a previsão da anterior (cancelada)
          prazoDias: normalizarPrazoDias(parsed.data.prazoDias),
          previstoAte: null,
          atrasoAvisadoEm: null,
          // registra a chave USADA nesta etiqueta (null = declaração de
          // conteúdo) — é o que a tela lê depois, e não o estado atual da nota
          nfeKey: r.nfeKey,
          ...(r.tracking ? { trackingCode: r.tracking } : {}),
          zip: destZip,
          address: `${c.street}, ${c.streetNumber}${c.complement ? ` — ${c.complement}` : ""}`,
          city: c.city,
          state: c.state,
        },
        create: {
          orderId: order.id,
          method: meioDeEnvio,
          publicCode,
          meOrderId: r.meOrderId,
          meService: parsed.data.service ?? null,
          meCarrier: parsed.data.carrier ?? null,
          mePrice: r.price,
          meStatus,
          labelUrl: r.labelUrl,
          weightKg: pesoKg,
          volumesJson: volumesDaEtiqueta,
          pieces: pecasDoPedido,
          meCompradoEm: new Date(),
          prazoDias: normalizarPrazoDias(parsed.data.prazoDias),
          nfeKey: r.nfeKey,
          trackingCode: r.tracking,
          zip: destZip,
          address: `${c.street}, ${c.streetNumber}${c.complement ? ` — ${c.complement}` : ""}`,
          city: c.city,
          state: c.state,
        },
      });
      // PORTA ÚNICA DO FINANCEIRO (RN-033): a etiqueta comprada vira despesa
      // de frete, já baixada — o dinheiro saiu da carteira do Melhor Envio
      registrarEtiquetaSemQuebrar(ship.id);
      await db.orderEvent.create({
        data: {
          orderId: order.id,
          type: "ENVIO",
          description: `Etiqueta comprada por ${user.name} — ${parsed.data.carrier ?? ""} ${parsed.data.service ?? ""} (R$ ${r.price.toFixed(2).replace(".", ",")}, ${pesoKg} kg) via Melhor Envio — ${r.nfeKey ? `com NF-e ${r.nfeKey}${r.xmlAnexado ? " (XML da nota anexado, a transportadora exigiu)" : ""}` : "com declaração de conteúdo"}${r.observacao ? ` — observação para a transportadora: "${r.observacao}"` : ""}`,
          userId: user.id,
        },
      });
      return NextResponse.json({ shipping: ship });
      } finally {
        await soltarTravaDaCompra(order.id);
      }
    }

    // RETOMAR: etiqueta paga que não gerou (status GERANDO) — regenera sem
    // recomprar. Fecha o buraco do dinheiro que saía e a etiqueta se perdia.
    if (action === "gerar") {
      if (!isManagerUp(user))
        return NextResponse.json(
          { error: "Só gerente ou admin podem gerar a etiqueta." },
          { status: 403 }
        );
      if (!order.shipping?.meOrderId)
        return NextResponse.json({ error: "Este pedido não tem etiqueta paga." }, { status: 409 });
      const rg = await meRetomarEtiqueta(user.companyId, order.shipping.meOrderId);
      if (!rg.ok) return NextResponse.json({ error: rg.error }, { status: 502 });
      const ship = await db.shipping.update({
        where: { id: order.shipping.id },
        data: {
          meStatus: "ETIQUETA",
          labelUrl: rg.labelUrl,
          ...(rg.tracking ? { trackingCode: rg.tracking } : {}),
        },
      });
      return NextResponse.json({ shipping: ship });
    }

    if (action === "etiqueta") {
      if (!order.shipping?.meOrderId)
        return NextResponse.json({ error: "Este pedido não tem etiqueta." }, { status: 409 });
      const url = await mePrintUrl(user.companyId, order.shipping.meOrderId);
      if (!url)
        return NextResponse.json(
          { error: "Não foi possível gerar o link da etiqueta agora." },
          { status: 502 }
        );
      await db.shipping.update({
        where: { id: order.shipping.id },
        data: { labelUrl: url },
      });
      return NextResponse.json({ url });
    }

    // cancelar (etiqueta ainda não postada; o valor volta para a carteira ME)
    if (!isManagerUp(user))
      return NextResponse.json(
        { error: "Só gerente ou admin podem cancelar frete." },
        { status: 403 }
      );
    if (!order.shipping?.meOrderId)
      return NextResponse.json({ error: "Este pedido não tem etiqueta." }, { status: 409 });
    const cancel = await meCancel(user.companyId, order.shipping.meOrderId);
    if (!cancel.ok)
      return NextResponse.json({ error: cancel.error }, { status: 502 });
    const ship = await db.shipping.update({
      where: { id: order.shipping.id },
      data: { meStatus: "CANCELADO" },
    });
    // PORTA ÚNICA (RN-033): o valor volta para a carteira do Melhor Envio,
    // então a despesa é estornada e cancelada — com rastro, nunca apagada
    cancelarEtiquetaSemQuebrar(user.companyId, order.shipping.meOrderId, ship.id);
    await db.orderEvent.create({
      data: {
        orderId: order.id,
        type: "ENVIO",
        description: `Etiqueta cancelada por ${user.name} — o valor volta para a carteira Melhor Envio da loja`,
        userId: user.id,
      },
    });
    return NextResponse.json({ shipping: ship });
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
