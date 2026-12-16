import { NextRequest, NextResponse, after } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { variacoesSobEncomenda } from "@/lib/sob-encomenda";
import { categoriasSobEncomenda } from "@/lib/sob-encomenda-data";
import { imageHref } from "@/lib/img";
import {
  condicoesDoLink,
  precisaDoLinkAtualizado,
  precoComDesconto,
} from "@/lib/catalogo/condicoes-da-campanha";
import { resolverCampanhaDoLink } from "@/lib/catalogo/condicoes-da-campanha-servidor";
import { corIgual } from "@/lib/capa-por-cor";
import { intakeLead, normalizePhone } from "@/lib/intake";
import { telefoneDoPedido } from "@/lib/catalogo/telefone-do-pedido";
import {
  telefoneDoWhatsAppDoPedido,
  juntarDepoisDoPedido,
} from "@/lib/comm/pedido-de-outro-numero";
import {
  chavesDoPedidoCatalogo,
  chavesDoRastroDeRecusa,
  ipDaRequisicao,
  registrarTentativa,
  segundosDeBloqueio,
} from "@/lib/rate-limit";
import {
  CAMPOS_DO_PEDIDO,
  dadosAceitos,
  lerCamposDaLoja,
  type CampoDoPedido,
  type FichaCampo,
} from "@/lib/catalogo/campos-do-pedido";
import { atribuirCampanhaPorUtm, resolveRef } from "@/lib/tracking/engine";
import {
  reservarOQueTiver,
  textoDaFalta,
  type PecasLivres,
  type FaltaDeEstoque,
} from "@/lib/reservations";
import { espelharEstoqueSemQuebrar } from "@/lib/nuvemshop";
import { espelharJueriSemQuebrar } from "@/lib/jueri";
import { catalogPrice, orderNumber, round2 } from "@/lib/orders";
import { modoValido, faltaParaOMinimo, textoDoMinimo } from "@/lib/catalogo/tabelas-de-preco";
import { resolverLink } from "@/lib/catalogo/tabelas-de-preco-servidor";
import { comNumeroUnico } from "@/lib/numero-do-pedido";
import { syncOpportunityValue, garantirCartaoDoPedido } from "@/lib/opportunity-sync";
import { avancarFunil } from "@/lib/funil-auto";
import { naEtapaViva } from "@/lib/funil/etapa-viva";
import { notifyNovoPedido } from "@/lib/notify";
import { brl, formatPhone } from "@/lib/format";
import { precosDoTamanho } from "@/lib/preco-por-tamanho";
import { lerMensagemDePedido } from "@/lib/catalogo/ler-mensagem";
import { acharVariacao } from "@/lib/cor-da-peca";
import { sincronizarPedidoSemQuebrar } from "@/lib/financeiro/porta-vendas";
import {
  descreverCampoRecusado,
  gravarRastroDoCatalogo,
  listarVariacoes,
  registrarRecusaDoPedido,
  TIPO_FLOOD,
  type LojaDoRastro,
  type RecusaDoPedido,
} from "@/lib/catalogo/recusa-do-pedido";

/**
 * Pedido vindo do catálogo público — POST /api/catalog/order
 *
 * Sem login: quando o cliente final toca em "Enviar pedido pelo WhatsApp",
 * o catálogo também registra o pedido AQUI, para ele aparecer na tela
 * Pedidos da loja com status "Aguardando pagamento".
 *
 *   • Com telefone → passa pelo Lead Intake Engine (deduplica cliente,
 *     cria conversa/oportunidade) e o pedido fica ligado a esse cliente.
 *   • Sem dados → cria um cliente "Cliente do catálogo (não identificado)"
 *     exclusivo do pedido; o vendedor preenche os dados depois, na tela
 *     do pedido.
 *
 * Preço e totais são recalculados no servidor (nunca confiamos no valor
 * enviado pelo navegador). O estoque NÃO baixa aqui — só quando o pedido
 * for marcado como pago (regra do sistema).
 */

/**
 * O catálogo aceita pedido com muitas linhas e o banco fica na nuvem: sem
 * folga, o pedido da cliente morre no meio e some (o incidente que a
 * proteção de protocolo resolve do outro lado).
 */
export const maxDuration = 60;

const itemSchema = z.object({
  productId: z.string().min(1),
  // cor VAZIA é aceita e lida como "Único" (RN-078): a peça sem cor da
  // Jueri era gravada com cor "" e o pedido dela era recusado inteiro como
  // "dados inválidos" — e o pedido antigo na fila do aparelho (RN-010) ainda
  // chega assim, depois de a peça ser renomeada
  color: z.string().max(200),
  size: z.string().min(1),
  quantity: z.number().int().positive().max(9999),
});

const schema = z.object({
  company: z.string().min(1), // slug da loja
  items: z.array(itemSchema).min(1).max(300),
  customer: z
    .object({
      name: z.string().max(120).optional(),
      phone: z.string().max(30).optional(),
      store: z.string().max(120).optional(),
      // campos EXTRAS configuráveis por loja (RN-027). Todos opcionais AQUI
      // de propósito: o reenvio automático (RN-010) guarda payload antigo, e
      // pedido não pode ser recusado por campo que faltou — quem obriga é o
      // formulário. O servidor só aproveita o que a loja configurou.
      cep: z.string().max(60).optional(),
      endereco: z.string().max(240).optional(),
      bairro: z.string().max(160).optional(),
      cidade: z.string().max(160).optional(),
      estado: z.string().max(80).optional(),
    })
    .optional(),
  message: z.string().max(10000).optional(), // texto enviado no WhatsApp
  ref: z.string().max(120).optional(), // link do vendedor/campanha (?ref=)
  c: z.string().max(60).optional(), // link rastreado por cliente (?c=)
  promo: z.string().max(60).optional(), // catálogo de campanha (desconto)
  // condição do link de campanha (RN-040): a loja edita desconto e mínimo do
  // `?ref=` sem mexer no endereço. Vai separado do `ref` porque o `ref` pode
  // vir LEMBRADO do aparelho (comissão, RN-005) e desconto lembrado cobraria
  // um valor que a vitrine não mostrou
  campanha: z.string().max(120).optional(),
  /** o desconto que a vitrine MOSTROU (conferido antes de gravar) */
  campanhaDesconto: z.number().int().min(0).max(100).optional(),
  /** TABELA DE PREÇO: código do link por onde a cliente entrou (atacado/varejo) */
  link: z.string().max(60).optional(),
  /**
   * PROTOCOLO DO ENVIO: código sorteado no aparelho da cliente antes de
   * mandar. É o que deixa o catálogo INSISTIR sem medo — se a internet
   * oscilar, ele tenta de novo (e até na próxima visita) e este código
   * garante que o pedido não entra duas vezes.
   */
  clientRef: z.string().min(6).max(60).optional(),
  /** sessão da Tracking Engine que gerou o pedido (faturamento por canal) */
  trackSessionId: z.string().max(60).optional(),
});

// rótulo humano de cada coluna que os campos extras alcançam (RN-027)
const ROTULO_DA_FICHA: Record<FichaCampo, string> = {
  zip: "CEP",
  street: "Endereço",
  streetNumber: "Número",
  district: "Bairro",
  city: "Cidade",
  state: "Estado",
};

/**
 * Aplica os campos extras do formulário (RN-027) na ficha — só o que MUDOU.
 * A detecção de mudança é o que deixa o reenvio automático (RN-010)
 * inofensivo: repetir o mesmo payload não grava evento duplicado na linha do
 * tempo, e o reenvio com o dado CORRIGIDO (mesma sacola, CEP novo) chega à
 * ficha mesmo quando o pedido já existe. Devolve as linhas aceitas (para as
 * notas do pedido) e o recorte (para o endereço do envio).
 */
async function aplicarCamposExtras(
  company: { id: string; catalogFormFields: string },
  customerId: string,
  doPayload: Record<string, string | undefined>
) {
  const digitado: Partial<Record<CampoDoPedido, string | undefined>> = {};
  for (const [campo, def] of Object.entries(CAMPOS_DO_PEDIDO)) {
    digitado[campo as CampoDoPedido] = doPayload[def.payload];
  }
  const aceitos = dadosAceitos(lerCamposDaLoja(company.catalogFormFields), digitado);
  const linhas = (Object.keys(ROTULO_DA_FICHA) as FichaCampo[])
    .filter((k) => aceitos[k] !== undefined)
    .map((k) => `${ROTULO_DA_FICHA[k]}: ${aceitos[k]}`);
  if (linhas.length === 0) return { linhas, aceitos };

  const atual = await db.customer.findFirst({
    where: { id: customerId, companyId: company.id },
    select: { zip: true, street: true, streetNumber: true, district: true, city: true, state: true },
  });
  const mudou = atual
    ? Object.fromEntries(
        Object.entries(aceitos).filter(([k, v]) => atual[k as FichaCampo] !== v)
      )
    : {};
  if (atual && Object.keys(mudou).length > 0) {
    // o que a cliente diz do próprio endereço VALE (régua da RN-024);
    // campo em branco nem chega aqui, então nada é apagado
    await db.customer.updateMany({
      where: { id: customerId, companyId: company.id },
      data: mudou,
    });
    // rastro na linha do tempo: a loja precisa saber que foi a CLIENTE quem
    // preencheu, e quando — mesma transparência do link de dados de envio
    await db.customerEvent.create({
      data: {
        companyId: company.id,
        customerId,
        type: "OUTRO",
        channel: "CATALOGO_PUBLICO",
        description: `Dados preenchidos pela própria cliente no pedido do catálogo — ${(
          Object.keys(mudou) as FichaCampo[]
        )
          .map((k) => `${ROTULO_DA_FICHA[k]}: ${mudou[k]}`)
          .join(" · ")}`,
      },
    });
  }
  return { linhas, aceitos };
}

export async function POST(req: NextRequest) {
  const bruto: unknown = await req.json().catch(() => null);
  const parsed = schema.safeParse(bruto);
  const ip = ipDaRequisicao(req.headers);
  // RECUSA DEIXA RASTRO (RN-010): toda recusa decidida AQUI é registrada na
  // Central de Comunicação da loja e no painel de Saúde — a cliente vê a
  // frase no celular, mas era a loja que ficava sem saber por que a mensagem
  // chegou no WhatsApp e o pedido não (relato Sutilli, 09/10/2026). O
  // registro NUNCA muda a resposta e vai no `after()`: a vitrine espera esta
  // resposta para abrir o WhatsApp, e o rastro não pode atrasá-la. Teto por
  // IP + loja (RN-044): esta recusa vem ANTES da trava do pedido, e sem teto
  // um script encheria a Central e a Saúde; por loja, não só por IP, senão a
  // operadora (CGNAT) de um bairro inteiro calava o rastro da loja ao lado.
  const recusar = (
    loja: LojaDoRastro | (() => Promise<LojaDoRastro>),
    status: number,
    corpo: Record<string, unknown> & { error: string },
    detalhe?: string | null
  ) => {
    const b = (typeof bruto === "object" && bruto !== null ? bruto : {}) as {
      clientRef?: unknown;
      items?: unknown;
      customer?: { name?: unknown; phone?: unknown };
    };
    const r: RecusaDoPedido = {
      status,
      motivo: corpo.error,
      detalhe,
      clientRef: typeof b.clientRef === "string" ? b.clientRef : null,
      itens: Array.isArray(b.items) ? b.items.length : null,
      cliente: {
        nome: typeof b.customer?.name === "string" ? b.customer.name : null,
        telefone: typeof b.customer?.phone === "string" ? b.customer.phone : null,
      },
    };
    after(async () => {
      try {
        const resolvida = typeof loja === "function" ? await loja() : loja;
        const chaves = chavesDoRastroDeRecusa(resolvida?.id ?? null, ip);
        if (chaves.length > 0) {
          if ((await segundosDeBloqueio(chaves)) !== null) return;
          // conta esta recusa (a que fecha o teto ainda é registrada; a seguinte não)
          await registrarTentativa(chaves);
        }
        await registrarRecusaDoPedido(resolvida, r);
      } catch {
        // o rastro é aviso: nunca vira erro
      }
    });
    return NextResponse.json(corpo, { status });
  };
  if (!parsed.success) {
    // a loja só se descobre pelo texto do corpo (o esquema recusou) — e o
    // campo que falhou, em português, é o que diz à lojista o que consertar
    const slug = (bruto as { company?: unknown } | null)?.company;
    const campos = parsed.error.issues.slice(0, 5).map(descreverCampoRecusado).join("; ");
    return recusar(
      () =>
        typeof slug === "string" && slug
          ? db.company.findUnique({ where: { slug }, select: { id: true, name: true } })
          : Promise.resolve(null),
      400,
      { error: "Dados inválidos" },
      `campos recusados — ${campos}`
    );
  }
  const input = parsed.data;

  const company = await db.company.findUnique({
    where: { slug: input.company },
  });
  // Loja suspensa não recebe pedido novo — trava no servidor, para não
  // depender só da página ter sumido (link antigo, cache, app do cliente).
  if (!company || company.suspended) {
    return recusar(
      company ?? null,
      404,
      { error: "Loja não encontrada" },
      company ? "loja suspensa" : `nenhuma loja com o endereço "${input.company.slice(0, 80)}"`
    );
  }

  // JÁ ENTROU? A cliente (ou o próprio catálogo, insistindo) pode mandar o
  // mesmo pedido mais de uma vez. Devolvemos o pedido que já existe em vez
  // de criar outro — a loja não pode receber a mesma venda em duplicidade,
  // nem segurar a peça duas vezes no estoque. Vem ANTES de qualquer recusa
  // (link de tabela vencido inclusive): o reenvio da fila do aparelho
  // (RN-010) de um pedido que JÁ ENTROU tem que responder "já registrado",
  // senão virava uma recusa falsa no rastro, mandando a lojista colar de novo
  // um pedido que existe (achado da revisão).
  if (input.clientRef) {
    const jaExiste = await db.order.findUnique({
      where: {
        companyId_clientRef: { companyId: company.id, clientRef: input.clientRef },
      },
      select: { id: true, number: true, customerId: true },
    });
    if (jaExiste) {
      // reenvio da MESMA sacola com um dado corrigido (a cliente errou o CEP
      // e mandou de novo): o pedido já existe, mas a correção não pode se
      // perder — a detecção de mudança dentro do aplicarCamposExtras é o que
      // impede o reenvio idêntico de duplicar evento na linha do tempo
      await aplicarCamposExtras(company, jaExiste.customerId, input.customer ?? {});
      return NextResponse.json(
        { ok: true, orderId: jaExiste.id, number: jaExiste.number, jaRegistrado: true },
        { status: 200 }
      );
    }
  }
  // TABELA DE PREÇO DO LINK (recurso gated). O navegador diz por qual link
  // entrou; QUEM DECIDE O PREÇO É AQUI. Link de loja que não ativou o recurso
  // (ou desativado) não vale, e a vitrine volta à tabela padrão da loja.
  const tabela = await resolverLink(company.id, input.link, company.priceTablesEnabled);
  // A CLIENTE VEIO POR UM LINK QUE NÃO VALE MAIS (desativado, ou o recurso
  // saiu do ar): NÃO cobrar pela tabela padrão. Ela viu preço de atacado na
  // tela; cair no varejo em silêncio cobraria a mais e ainda faria a
  // exigência de quantidade mínima sumir sem ninguém perceber.
  if (input.link && !tabela) {
    return recusar(
      company,
      409,
      {
        error:
          "Este link de preço não está mais valendo. Peça o link atualizado para a loja antes de enviar o pedido.",
        linkInvalido: true,
      },
      `link de tabela de preço "${input.link.slice(0, 60)}" desativado, inexistente ou recurso desligado na loja`
    );
  }
  // campanha e tabela de preço não se somam: são endereços diferentes, e um
  // pedido que chegasse com os dois teria desconto sobre atacado — valor que
  // nenhuma tela mostrou. Manda a tabela do link.
  const modoDePreco = tabela?.priceMode ?? modoValido(company.catalogPriceMode);
  // MESMO preço que a vitrine mostrou: a cliente não pode ver um valor na
  // tela e receber outro na confirmação do pedido
  const precoVitrine = (p: { retailPrice: number; wholesalePrice: number }) =>
    catalogPrice(p, modoDePreco);

  // ---- RITMO (RN-044): pedido NOVO tem teto por IP ----
  //
  // Sem isto, um script criava pedidos falsos de graça — cada um RESERVANDO
  // estoque sem prazo (RN-003): o ataque mais barato contra uma loja. A
  // trava fica DEPOIS da idempotência do protocolo, de propósito: o reenvio
  // do MESMO pedido (clientRef) já retornou lá em cima e nunca é barrado —
  // pedido do catálogo não pode se perder (RN-010). E quem está bloqueado
  // NÃO conta de novo: o reenvio automático insistindo não pode esticar o
  // próprio bloqueio para sempre.
  const chavesRitmo = chavesDoPedidoCatalogo(company.id, ip);
  const recusaDeRitmo = NextResponse.json(
    {
      error:
        "Muitos pedidos seguidos deste aparelho — aguarde alguns minutos. " +
        "Pode ficar tranquila: o catálogo guarda o pedido e reenvia sozinho.",
    },
    { status: 429 }
  );
  if (chavesRitmo.length > 0) {
    if ((await segundosDeBloqueio(chavesRitmo)) !== null) return recusaDeRitmo;
    const travouAgora = await registrarTentativa(chavesRitmo);
    if (travouAgora !== null) {
      // a trava fechou NESTE pedido: recusa e deixa rastro para a loja e a
      // plataforma verem (Central de Comunicação + Saúde) — trava muda nunca
      const minutos = Math.ceil(travouAgora / 60);
      after(() =>
        gravarRastroDoCatalogo({
          loja: company,
          tipo: TIPO_FLOOD,
          texto: `Enxurrada de pedidos do catálogo de um mesmo endereço (IP ${ip}): a trava de ritmo fechou por ${minutos} min. Pedido legítimo reenvia sozinho depois.`,
          resumo: `trava de ritmo do catálogo fechou por ${minutos} min (IP ${ip})`,
        })
      );
      return recusaDeRitmo;
    }
  }

  // CONDIÇÃO DO LINK DE CAMPANHA (RN-040): o desconto e o pedido mínimo
  // próprios do `?ref=` desta visita, recalculados AQUI (RN-009).
  const campanha = input.campanha
    ? await resolverCampanhaDoLink(company.id, input.campanha)
    : null;
  const condicoes = condicoesDoLink(campanha, company, !!tabela || !!input.promo);
  // MUDOU O PREÇO ENTRE A TELA E O ENVIO? O PEDIDO ENTRA ASSIM MESMO.
  //
  // A primeira versão recusava com 409, como faz a tabela de preço. Mas ali o
  // link some por ação rara, e aqui EDITAR O DESCONTO é a ação de todo dia
  // que esta entrega acabou de dar para a lojista. Pedido que fica na fila do aparelho
  // (RN-010) e volta recusado é DESCARTADO pelo reenvio: a mensagem já chegou
  // no WhatsApp da vendedora e o pedido não existiria — o incidente que criou
  // a RN-010. Então o pedido ENTRA sempre, pelo preço que o servidor calcula
  // (RN-009, nunca pelo número que o navegador mandou), e a diferença é
  // GRITADA na ficha para a loja resolver com a cliente.
  const descontoVisto = input.campanhaDesconto ?? 0;
  const precoMudou =
    !!input.campanha && precisaDoLinkAtualizado(descontoVisto, condicoes.desconto);
  const avisoDeMudanca = precoMudou
    ? `⚠️ As condições deste link mudaram entre a tela e o envio: a cliente viu ${
        descontoVisto > 0 ? `${descontoVisto}% de desconto` : "o preço cheio"
      } e o link agora dá ${
        condicoes.desconto > 0 ? `${condicoes.desconto}%` : "o preço cheio"
      }. O pedido foi gravado pelo valor de AGORA — confirme com a cliente antes de cobrar.`
    : null;

  // (o aviso do TOTAL que não bate é decidido mais abaixo, com o subtotal)

  // Catálogo de CAMPANHA: o desconto é da loja e recalculado AQUI — só vale
  // se a campanha existe, está ativa e o produto faz parte dela
  const promo = input.promo
    ? await db.promoCatalog.findUnique({
        where: { companyId_slug: { companyId: company.id, slug: input.promo } },
        include: { products: { select: { productId: true } } },
      })
    : null;
  const promoActive = promo?.active && !tabela ? promo : null;
  const promoProductIds = new Set(
    promoActive?.products.map((p) => p.productId) ?? []
  );
  const promoPrice = (productId: string, price: number) =>
    promoActive && promoProductIds.has(productId)
      ? Math.round(price * (1 - promoActive.discount / 100) * 100) / 100
      : // DESCONTOS NÃO SE SOMAM (RN-040): `condicoesDoLink` já devolveu zero
        // quando existe tabela de preço ou catálogo de campanha na visita
        precoComDesconto(price, condicoes.desconto);

  // Resolve as variações (produto ativo + cor + tamanho) dentro da loja
  const productIds = [...new Set(input.items.map((i) => i.productId))];
  const products = await db.product.findMany({
    where: { id: { in: productIds }, companyId: company.id, active: true },
    include: {
      // todas as fotos, mas SÓ id+cor (o base64 fica no banco): o item
      // guarda a foto DA COR escolhida, não a capa geral (incidente Entre
      // Linhas: item Azul Serenity com foto da peça Preta)
      images: { orderBy: { order: "asc" }, select: { id: true, color: true } },
      variants: true,
    },
  });
  const productById = new Map(products.map((p) => [p.id, p]));
  // A COR SEPARADA EM PRODUTO PRÓPRIO (RN-050): o pedido que estava no
  // aparelho da cliente (RN-010) aponta para o produto de ANTES + cor. Sem
  // este caminho, a linha não achava a variação, o pedido INTEIRO voltava
  // 404 e o reenvio o descartava — o pedido perdido que a RN-010 proíbe.
  // a variação pela régua da peça sem cor (RN-078): exata primeiro, e só a
  // cor vazia faz a ponte para "Único"
  const faltam = input.items.filter(
    (i) => !acharVariacao(productById.get(i.productId)?.variants ?? [], i.color, i.size)
  );
  const separadas = faltam.length
    ? await db.productVariant.findMany({
        where: {
          separadaDeId: { in: [...new Set(faltam.map((i) => i.productId))] },
          product: { companyId: company.id, active: true },
        },
        include: {
          product: {
            include: {
              images: { orderBy: { order: "asc" }, select: { id: true, color: true } },
              variants: true,
            },
          },
        },
      })
    : [];

  type Line = {
    productId: string;
    variantId: string;
    name: string;
    sku: string | null;
    imageUrl: string | null;
    color: string;
    size: string;
    quantity: number;
    unitPrice: number;
    total: number;
    /** o que decide "sob encomenda" (RN-076) */
    product: { sobEncomenda: boolean | null; category: string; jueriId: string | null };
  };
  const lines: Line[] = [];
  for (const item of input.items) {
    const separada = acharVariacao(
      separadas.filter((v) => v.separadaDeId === item.productId),
      item.color,
      item.size
    );
    const noProduto = acharVariacao(productById.get(item.productId)?.variants ?? [], item.color, item.size);
    const product = noProduto ? productById.get(item.productId) : separada?.product;
    const variant = noProduto ?? separada;
    if (!product || !variant) {
      // a peça que a vitrine mostrou não existe mais do jeito que foi pedida
      // (desativada, apagada, cor/tamanho renomeados, ou de outra loja). O
      // rastro diz QUAL — é a única forma de a loja descobrir
      const cadastrado = productById.get(item.productId);
      // o rastro mostra a cor que CHEGOU (vazia é dito, não traduzido)
      const pedida = `${item.color.trim() ? item.color.slice(0, 40) : "(cor vazia)"} / ${item.size.slice(0, 40)}`;
      return recusar(
        company,
        404,
        {
          error:
            "Uma das peças deste pedido não está mais disponível no catálogo da loja. Atualize a página e monte o pedido de novo.",
        },
        cadastrado
          ? `a peça "${cadastrado.name}" existe, mas não tem a variação ${pedida} (tem: ${listarVariacoes(cadastrado.variants)})`
          : `peça ${item.productId.slice(0, 40)} (${pedida}) não existe, está inativa ou é de outra loja`
      );
    }
    // SKU da VARIAÇÃO escolhida (o do produto é o da 1ª variação importada —
    // mostrava o SKU da Preta num item Azul Serenity); foto DA COR escolhida
    const fotoItem =
      product.images.find((im) => corIgual(im.color, variant.color)) ??
      product.images[0];
    // O PREÇO É O DO TAMANHO (RN-118): o próprio da variação quando existe,
    // senão o do modelo — a MESMA conta que a vitrine fez para mostrar
    const precoDaLinha = promoPrice(product.id, precoVitrine(precosDoTamanho(product, variant)));
    lines.push({
      productId: product.id,
      variantId: variant.id,
      name: product.name,
      sku: variant.sku ?? product.sku,
      imageUrl: fotoItem ? imageHref(fotoItem.id) : null,
      color: variant.color,
      size: variant.size,
      quantity: item.quantity,
      // preço vigente no catálogo (com o desconto da campanha, se houver);
      // round2: 3 × 19,90 em float dá 59.699999… — o gravado tem que ser 59,70
      unitPrice: precoDaLinha,
      total: round2(item.quantity * precoDaLinha),
      product: { sobEncomenda: product.sobEncomenda, category: product.category, jueriId: product.jueriId },
    });
  }
  // QUANTIDADE MÍNIMA DO ATACADO: a tela já avisa e desabilita o botão, mas
  // quem decide é o servidor — o navegador é do cliente. Só vale no link de
  // atacado; catálogo normal (e loja que não ativou o recurso) nunca cai aqui.
  const faltasDoMinimo = faltaParaOMinimo(
    input.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    products.map((p) => ({ id: p.id, name: p.name, minQuantity: p.minQuantity })),
    modoDePreco === "ATACADO" && tabela ? "ATACADO" : "VAREJO"
  );
  if (faltasDoMinimo.length > 0) {
    return recusar(
      company,
      409,
      { error: textoDoMinimo(faltasDoMinimo), minimoAtacado: faltasDoMinimo },
      "quantidade mínima do atacado não atingida (link de tabela ATACADO)"
    );
  }

  // round2: soma de floats deixa centavo fantasma (10.1+20.2 = 30.299999…)
  // e o valor gravado tem que bater com o que a cliente vê e paga
  const subtotal = round2(lines.reduce((a, l) => a + l.total, 0));
  const totalPieces = lines.reduce((a, l) => a + l.quantity, 0);

  // O TOTAL DA MENSAGEM NÃO BATE COM O GRAVADO? O PEDIDO ENTRA E A LOJA É
  // AVISADA (RN-118, achado da revisão). A mensagem do WhatsApp foi montada
  // pela tela da cliente, com os preços que ELA viu; o pedido é gravado pelo
  // preço do servidor (RN-009). Página aberta antes de um preço mudar — ou o
  // pedido que ficou na fila do aparelho (RN-010) — chegava com dois totais
  // diferentes e nada dizia. Recusar perderia o pedido; calar faria a loja
  // cobrar um valor que a cliente não viu. A campanha que mudou já tem o
  // aviso dela, mais específico.
  let avisoDoTotal: string | null = null;
  if (!avisoDeMudanca) {
    let visto: number | null = null;
    try {
      visto = lerMensagemDePedido(input.message ?? "").totalValor;
    } catch {
      visto = null;
    }
    if (visto !== null && Math.abs(visto - subtotal) > 0.01) {
      const brl = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;
      avisoDoTotal = `⚠️ O total que a cliente viu na tela (${brl(visto)}) é diferente do valor gravado (${brl(subtotal)}): algum preço mudou entre ela abrir o catálogo e enviar. O pedido foi gravado pelo preço de AGORA — confirme com a cliente antes de cobrar.`;
    }
  }

  // REGRA DE COMISSÃO da loja: QUEM MANDA O LINK LEVA A VENDA — e SÓ ele.
  // A cliente chega no WhatsApp, a vendedora manda o link dela, a cliente
  // pede: o pedido é dessa vendedora. É ela quem atendeu e fechou.
  // A carteira acompanha (a cliente passa a ser de quem vendeu), senão o
  // cadastro apontaria para uma pessoa e a comissão para outra.
  let linkSellerId: string | null = null;
  if (input.ref) {
    linkSellerId = (await resolveRef(company.id, input.ref)).sellerId;
  }
  // Cliente do link rastreado (?c=): quem recebeu o link da vendedora
  const linkCustomer = input.c
    ? await db.customer.findFirst({
        where: {
          companyId: company.id,
          OR: [{ linkCode: input.c }, { id: input.c }],
        },
        select: {
          id: true,
          city: true,
          state: true,
          ownerId: true,
          phone: true,
        },
      })
    : null;

  // ---- Cliente ----
  const rawPhone = input.customer?.phone ?? "";
  const hasPhone = rawPhone.replace(/\D/g, "").length >= 8;
  const displayName =
    input.customer?.name?.trim() || input.customer?.store?.trim() || "";

  let customerId: string;
  let conversationId: string | null = null;
  let customerCity: string | null = null;
  let customerState: string | null = null;
  let opportunityId: string | null = null;
  // COMISSÃO DO CATÁLOGO: SÓ O LINK DECIDE.
  //
  // O pedido é de quem mandou o link — e de mais ninguém. Não existe mais o
  // "sem link, fica com a responsável pela cliente": era esse desvio que
  // fazia o orçamento nascido do link da Lara cair no painel da Juliana só
  // porque a cliente estava na carteira dela. Cada painel tem exatamente os
  // pedidos que vieram do link daquela vendedora.
  //
  // Sem vendedora no link, o pedido nasce SEM DONA: é da loja. A gerência
  // enxerga, e o pedido não vira PAGO enquanto alguém não assumir (a regra
  // "só vira pago com vendedora" já existe) — assim ninguém recebe comissão
  // por uma venda que não fez, e nenhuma venda fica sem responsável.
  const orderSellerId: string | null = linkSellerId;

  // TELEFONE DIGITADO ERRADO NÃO INVENTA CLIENTE (RN-021).
  //
  // Incidente Toque Leve (20/08/2026): a cliente errou UM dígito ao preencher
  // o pedido no catálogo. Como o telefone digitado sempre mandava, nasceu um
  // segundo cadastro — e com ele uma segunda conversa. A Nívia atendia pelo
  // WhatsApp de verdade e a Letícia respondia no cadastro do número errado:
  // cada uma via metade do assunto, e o que saía pelo número errado ficava no
  // ✓ simples para sempre, porque não existe ninguém naquele número.
  //
  // Quando a cliente entra pelo LINK PESSOAL dela (`?c=`, o que a vendedora
  // mandou no WhatsApp), o sistema JÁ SABE quem ela é — e esse número é
  // verificado: ela está falando dele. O digitado é palpite. Então o link
  // manda, e o que ela digitou fica anotado no pedido para a loja conferir.
  const telefoneDoLink = linkCustomer?.phone ?? "";
  // O WEBHOOK CHEGOU PRIMEIRO? (RN-097) Se a mensagem DESTE pedido já está
  // numa conversa da loja, o WhatsApp de quem a mandou é o número verificado
  // — o aparelho que montou o pedido —, e o pedido nasce nesse cadastro em
  // vez de inventar outro com o telefone digitado.
  const peloWhatsApp = await telefoneDoWhatsAppDoPedido(company.id, input.message);
  const escolha = telefoneDoPedido({
    digitado: rawPhone,
    doLink: telefoneDoLink,
    doWhatsApp: peloWhatsApp?.telefone,
  });
  const telefoneDivergente = escolha.divergente;
  // a bolha que o intake do catálogo criar (RN-043) — a junção no fim da
  // rota (RN-097) precisa saber qual é para tirá-la quando a mensagem de
  // verdade chegou de outro número no meio do caminho
  let bolhaDoCatalogoId: string | null = null;

  // (sem telefone digitado, o caminho do link continua sendo o de baixo —
  // esta trava só decide QUAL telefone vale quando a cliente digitou um)
  if (hasPhone || escolha.fonte === "whatsapp") {
    // Com telefone: entra pelo Lead Intake Engine (deduplica, cria
    // conversa e oportunidade — nenhum contato se perde).
    const result = await intakeLead(company.id, {
      phone: normalizePhone(escolha.telefone),
      name: displayName || undefined,
      origin: "CATALOGO_PUBLICO",
      message: input.message,
      // RN-044, o outro lado da corrida: se o webhook gravou a mensagem de
      // verdade primeiro (a cliente apertou enviar no wa.me antes de este
      // POST chegar), o intake reaproveita aquela bolha em vez de criar a
      // segunda — só a COM id do WhatsApp, e só dentro da mesma meia hora.
      reaproveitarBolha: "do-whatsapp",
      opportunityTitle: `Pedido do catálogo — ${totalPieces} ${totalPieces === 1 ? "peça" : "peças"}`,
      value: subtotal,
      // cliente NOVA que chegou pelo link da vendedora já nasce na carteira
      // DELA: sem isso o intake gastava a vez do rodízio e a tarefa/card
      // nasciam de outra vendedora — para serem repontados logo abaixo, com
      // rastro falso no meio (auditoria 07/08/2026)
      ...(linkSellerId ? { ownerId: linkSellerId } : {}),
    });
    customerId = result.customer.id;
    conversationId = result.conversation?.id ?? null;
    customerCity = result.customer.city;
    customerState = result.customer.state;
    bolhaDoCatalogoId = result.mensagemReaproveitada ? null : (result.message?.id ?? null);
    // a carteira segue a venda: quem vendeu passa a cuidar da cliente. Fica
    // registrado na linha do tempo dela (troca de carteira mexe em dinheiro).
    if (linkSellerId && result.customer.ownerId !== linkSellerId) {
      const anterior = result.customer.ownerId
        ? await db.user.findUnique({
            where: { id: result.customer.ownerId },
            select: { name: true },
          })
        : null;
      const novo = await db.user.findUnique({
        where: { id: linkSellerId },
        select: { name: true },
      });
      await db.customer.update({
        where: { id: result.customer.id },
        data: { ownerId: linkSellerId },
      });
      await db.customerEvent.create({
        data: {
          companyId: company.id,
          customerId: result.customer.id,
          type: "OUTRO",
          description: anterior
            ? `Responsável alterada de ${anterior.name} para ${novo?.name ?? "—"}: pedido feito pelo link dela no catálogo`
            : `${novo?.name ?? "Vendedora"} assumiu a cliente: pedido feito pelo link dela no catálogo`,
        },
      });
    }
    // Aqui só entra a oportunidade que o intake ACABOU de criar. Quando ele
    // reaproveita uma negociação já aberta, quem a amarra é o
    // garantirCartaoDoPedido logo após criar o pedido (funil vivo,
    // 13/08/2026) — e apagar o pedido não a apaga: a exclusão só leva junto
    // cartão que NASCEU com o pedido (janela de 10min em nasceuComOPedido).
    opportunityId = result.opportunity?.id ?? null;
  } else if (linkCustomer) {
    // Link rastreado sem telefone digitado: o pedido é do cliente do link.
    customerId = linkCustomer.id;
    customerCity = linkCustomer.city;
    customerState = linkCustomer.state;
    // pedido do catálogo também vira card no funil
    // naEtapaViva: a etapa pode ser apagada pelo editor do funil (RN-091)
    // no meio — tenta de novo em vez de derrubar o pedido
    const cartao = await naEtapaViva(
      async () =>
        (
          await db.originRule.findUnique({
            where: {
              companyId_origin: {
                companyId: company.id,
                origin: "CATALOGO_PUBLICO",
              },
            },
            include: { stage: true },
          })
        )?.stage ??
        (await db.stage.findFirst({
          where: { pipeline: { companyId: company.id } },
          orderBy: { order: "asc" },
        })),
      (stage) =>
        db.opportunity.create({
          data: {
            companyId: company.id,
            customerId: linkCustomer.id,
            stageId: stage.id,
            title: `Pedido do catálogo — ${totalPieces} ${totalPieces === 1 ? "peça" : "peças"}`,
            value: subtotal,
            status: stage.isWon ? "WON" : stage.isLost ? "LOST" : "OPEN",
          },
        })
    );
    if (cartao) opportunityId = cartao.criado.id;
  } else {
    // Sem dados: cria um cliente próprio do pedido para o vendedor
    // completar manualmente na tela do pedido.
    const anon = await db.customer.create({
      data: {
        companyId: company.id,
        name: displayName || "Cliente do catálogo (não identificado)",
        phone: "",
        origin: "CATALOGO_PUBLICO",
      },
    });
    await db.customerEvent.create({
      data: {
        companyId: company.id,
        customerId: anon.id,
        type: "LEAD_CRIADO",
        channel: "CATALOGO_PUBLICO",
        description: "Pedido pelo catálogo sem identificação do cliente",
      },
    });
    customerId = anon.id;

    // Cria a oportunidade no Funil mesmo sem telefone — todo pedido do
    // catálogo deve aparecer no funil de vendas para acompanhamento.
    // naEtapaViva: a etapa pode ser apagada pelo editor do funil (RN-091)
    // no meio — tenta de novo em vez de derrubar o pedido
    const cartao = await naEtapaViva(
      async () =>
        (
          await db.originRule.findUnique({
            where: {
              companyId_origin: {
                companyId: company.id,
                origin: "CATALOGO_PUBLICO",
              },
            },
            include: { stage: true },
          })
        )?.stage ??
        (await db.stage.findFirst({
          where: { pipeline: { companyId: company.id } },
          orderBy: { order: "asc" },
        })),
      (stage) =>
        db.opportunity.create({
          data: {
            companyId: company.id,
            customerId: anon.id,
            stageId: stage.id,
            title: `Pedido do catálogo — ${totalPieces} ${totalPieces === 1 ? "peça" : "peças"}`,
            value: subtotal,
            status: stage.isWon ? "WON" : stage.isLost ? "LOST" : "OPEN",
          },
        })
    );
    if (cartao) opportunityId = cartao.criado.id;
  }

  // ---- Campos extras do formulário (RN-027) ----
  // Recorte por lista: só entra na ficha o que a LOJA configurou pedir — o
  // resto do payload é descartado, venha de onde vier.
  const { linhas: linhasDosExtras, aceitos: dadosExtras } = await aplicarCamposExtras(
    company,
    customerId,
    input.customer ?? {}
  );
  // o endereço que acompanha o pedido (mapa de envios) usa o que ela
  // ACABOU de dizer, não a cópia antiga da ficha
  if (dadosExtras.city) customerCity = dadosExtras.city;
  if (dadosExtras.state) customerState = dadosExtras.state;

  const noteLines = [
    "Pedido recebido pelo catálogo público.",
    input.customer?.store ? `Loja: ${input.customer.store}` : null,
    input.customer?.name ? `Nome: ${input.customer.name}` : null,
    input.customer?.phone ? `Telefone: ${input.customer.phone}` : null,
    // os campos extras que a loja pediu ficam escritos no pedido (RN-027)
    ...linhasDosExtras,
    telefoneDivergente
      ? escolha.fonte === "whatsapp"
        ? `⚠️ A cliente digitou um telefone diferente do WhatsApp de onde mandou o pedido (${formatPhone(escolha.telefone)}). O pedido ficou no cadastro do WhatsApp, que é o número por onde ela fala — confira qual está certo.`
        : `⚠️ A cliente digitou um telefone diferente do WhatsApp dela (${telefoneDoLink}). O pedido ficou no cadastro do WhatsApp, que é o número por onde ela fala — confira qual está certo.`
      : null,
  ].filter(Boolean);

  // RASTRO DA COMISSÃO: o pedido carrega, escrito, de que link ele veio.
  // Discussão de comissão sem prova é briga — aqui a prova fica no próprio
  // pedido: link da fulana, link que não identificou ninguém, ou link geral
  // da loja.
  let notaComissao: string | null = null;
  if (!input.ref) {
    notaComissao =
      "Pedido feito pelo link geral do catálogo (sem vendedora no link) — a venda é da loja." +
      " Defina a responsável no pedido antes de marcar como pago.";
  } else if (linkSellerId) {
    const doLink = await db.user.findUnique({
      where: { id: linkSellerId },
      select: { name: true },
    });
    notaComissao = `Venda de ${doLink?.name ?? "—"}: a cliente pediu pelo link dela no catálogo.`;
  } else {
    // ref veio, mas não bateu com ninguém: a venda fica da loja (não é
    // chutada para a carteira) e o aviso diz exatamente o que conferir.
    //
    // CAMPANHA PAUSADA TEM AVISO PRÓPRIO (achado da revisão de 01/09/2026):
    // desde que o endereço de campanha deixou de cair na regra do primeiro
    // nome (RN-040), o link pausado passa por aqui — e mandar a lojista
    // "conferir se há duas pessoas com o mesmo primeiro nome" seria conselho
    // errado para o que agora é a consequência normal de pausar.
    const campanhaDoRef = await db.trackCampaign.findFirst({
      where: { companyId: company.id, slug: (input.ref ?? "").trim().toLowerCase() },
      select: { name: true, active: true, archivedAt: true },
    });
    notaComissao = campanhaDoRef
      ? `O pedido veio da campanha "${campanhaDoRef.name}", que está ${
          campanhaDoRef.archivedAt ? "encerrada" : "pausada"
        } — por isso a venda ficou da loja, sem vendedora. Defina a responsável antes de marcar como pago.`
      : `O link usado ("${input.ref}") não identificou nenhuma vendedora da equipe — a venda ficou da loja.` +
        " Confira se o nome bate com o cadastro (e se não há duas pessoas com o mesmo primeiro nome), e defina a responsável antes de marcar como pago.";
  }

  // RESERVA DO CATÁLOGO — o buraco que fazia a peça sumir.
  //
  // O pedido montado pela vendedora já segurava o estoque; o pedido do
  // catálogo (o mais comum: a vendedora manda o link e a cliente monta) não
  // segurava nada. A peça continuava à venda para todo mundo e, quando a
  // cliente ia pagar no dia seguinte, tinha acabado. Agora o catálogo reserva
  // na mesma transação que cria o pedido.
  //
  // Se faltar peça, o pedido AINDA assim é criado (com o que havia reservado)
  // e o que faltou fica escrito nele: no mesmo clique a cliente já mandou o
  // pedido pelo WhatsApp, então recusar aqui faria a loja receber a mensagem
  // sem ter pedido nenhum na tela — venda perdida no escuro.
  // SESSÃO DE NAVEGAÇÃO → PEDIDO: valida que a sessão é DESTA loja antes de
  // gravar (id vem do navegador; sessão de outra loja é ignorada). É o
  // vínculo que deixa a Inteligência somar faturamento PAGO por canal.
  let trackSessionId: string | null = null;
  if (input.trackSessionId) {
    const sessao = await db.trackSession.findFirst({
      where: { id: input.trackSessionId, companyId: company.id },
      select: { id: true, utmCampaign: true },
    });
    trackSessionId = sessao?.id ?? null;
    // ?utm_campaign=<etiqueta> vira a campanha do cliente — só quando ele
    // ainda não tem (vale o primeiro contato). Nunca derruba o pedido.
    if (sessao?.utmCampaign) {
      await atribuirCampanhaPorUtm(company.id, customerId, sessao.utmCampaign).catch(
        () => {}
      );
    }
  }

  // a peça que vende SOB ENCOMENDA (RN-076): a sacola passa do estoque e a
  // baixa não para nele — nunca "faltou", fica negativa (a produzir)
  const livres: PecasLivres = variacoesSobEncomenda(
    lines.map((l) => ({ id: l.variantId, product: l.product })),
    await categoriasSobEncomenda(company.id)
  );
  let faltas: FaltaDeEstoque[] = [];
  // o que foi DE FATO segurado — é isso (e não a quantidade pedida) que a
  // Jueri desconta; com reserva parcial, mandar o pedido inteiro deixava o
  // ERP da loja com estoque errado para sempre (auditoria 07/08/2026)
  let seguradas: { variantId: string; quantity: number }[] = [];
  const criarPedido = () =>
    db.$transaction(async (tx) => {
    const reserva = await reservarOQueTiver(
      tx,
      lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.quantity,
        label: `${l.name} (${l.color} ${l.size})`,
      })),
      livres
    );
    faltas = reserva.faltas;
    seguradas = reserva.seguradas;
    const last = await tx.order.findFirst({
      where: { companyId: company.id },
      orderBy: { number: "desc" },
      select: { number: true },
    });
    const criado = await tx.order.create({
      data: {
        companyId: company.id,
        number: (last?.number ?? 0) + 1,
        customerId,
        conversationId,
        opportunityId,
        sellerId: orderSellerId,
        clientRef: input.clientRef ?? null,
        trackSessionId,
        // TABELA que precificou: sem este carimbo, um pedido de atacado
        // reaberto/recalculado depois voltaria com preço de varejo
        // SÓ quando veio de um link de tabela. Carimbar sempre foi tentado e
        // recusado na revisão de 01/09/2026: `priceMode` não é só informação
        // de preço — a porta única do Financeiro (RN-033) escolhe a categoria
        // da receita por ele, e passar a carimbar mudaria a venda do catálogo
        // de loja VAREJO de "Venda atacado" para "Venda varejo" no meio do
        // ano, quebrando a linha do DRE. Quem responde "qual preço este
        // pedido usa" é `precoSugeridoNoPedido`, pela ORIGEM do pedido.
        priceMode: tabela ? modoDePreco : null,
        // qual link de campanha precificou (RN-040): é o que explica o valor
        // meses depois e o que o resgate pelo WhatsApp reaproveita
        // SEMPRE que o link foi usado, mesmo sem desconto: é por esta coluna
        // que a exclusão conta os pedidos da campanha (achado da revisão)
        campaignRef: campanha ? campanha.slug : null,
        campaignDiscount: campanha ? condicoes.desconto : 0,
        status: "AGUARDANDO_PAGAMENTO",
        stockDeducted: true, // a peça está segurada desde já
        subtotal,
        // pedido do catálogo não tem frete nem ajuste: valor vendido = total
        netTotal: subtotal,
        total: subtotal,
        notes: [
        ...noteLines,
        // POR QUE ESTE PEDIDO SAIU MAIS BARATO: sem esta linha, o valor não
        // se explicava depois (a tabela de preço deixa `priceMode`; a
        // condição do link não deixava nada) — achado da revisão
        ...(campanha && condicoes.desconto > 0
          ? [`🏷 Link da campanha “${campanha.name}” — ${condicoes.desconto}% de desconto já aplicado.`]
          : []),
        ...(avisoDeMudanca ? [avisoDeMudanca] : []),
        ...(avisoDoTotal ? [avisoDoTotal] : []),
        ...(faltas.length
          ? [`⚠️ Sem estoque para parte do pedido — ${textoDaFalta(faltas)}.`]
          : []),
      ].join("\n"),
        // só as colunas do item: o que decide "sob encomenda" (RN-076) viajou
        // na linha para a reserva, e não é coluna do OrderItem
        items: { create: lines.map(({ product: _p, ...l }) => l) },
        payments: {
          create: { method: "PIX", amount: subtotal, status: "PENDENTE" },
        },
        shipping: { create: { cost: 0, city: customerCity, state: customerState } },
        events: {
          create: [
            { type: "CRIADO", description: "Pedido recebido pelo catálogo público" },
            ...(avisoDeMudanca ? [{ type: "NOTA" as const, description: avisoDeMudanca }] : []),
            ...(avisoDoTotal ? [{ type: "NOTA" as const, description: avisoDoTotal }] : []),
            ...(notaComissao ? [{ type: "NOTA" as const, description: notaComissao }] : []),
          // a peça acabou entre montar o carrinho e enviar: a loja precisa
          // saber ANTES de cobrar, para combinar troca/reposição
          ...(faltas.length
            ? [
                {
                  type: "NOTA" as const,
                  description: `⚠️ Estoque insuficiente na entrada do pedido — ${textoDaFalta(faltas)}. O que havia foi reservado; combine o restante com a cliente.`,
                },
              ]
            : []),
          ],
        },
      },
      include: { items: true },
    });
    // movimento auditável da reserva — pelo que foi DE FATO segurado, nunca
    // pela quantidade pedida (reserva parcial devolvia fantasma no cancelar)
    if (reserva.seguradas.length > 0) {
      await tx.inventoryMovement.createMany({
        data: reserva.seguradas.map((s) => ({
          companyId: company.id,
          variantId: s.variantId,
          orderId: criado.id,
          type: "SAIDA" as const,
          quantity: s.quantity,
          reason: `Reserva — pedido ${orderNumber(criado.number)}`,
        })),
      });
    }
    return criado;
      },
      // o padrão do Prisma são 5s — apertado para carrinho grande com o
      // banco na nuvem
      { timeout: 20_000, maxWait: 10_000 }
    );

  let order: Awaited<ReturnType<typeof criarPedido>>;
  try {
    // dois pedidos no MESMO instante (outra cliente, painel, Nuvemshop)
    // disputam o mesmo número — quem perde a corrida tenta de novo do zero
    order = await comNumeroUnico(criarPedido);
    // CONVERSÃO MARCADA NO SERVIDOR, uma vez por pedido CRIADO. Antes era o
    // navegador (evento order_submitted) quem marcava: reenviar a mesma
    // sacola numa visita nova contava DUAS conversões para UM pedido — os
    // caminhos de pedido repetido (protocolo) não passam por aqui.
    if (trackSessionId) {
      await db.trackSession
        .update({ where: { id: trackSessionId }, data: { converted: true } })
        .catch(() => {});
    }
  } catch (e) {
    // CORRIDA: dois envios do mesmo protocolo chegaram juntos e os dois
    // passaram pela conferência acima. O índice único barra o segundo — e
    // aqui devolvemos o pedido que o primeiro criou, em vez de estourar erro
    // (para o catálogo, insistir tem que ser sempre seguro).
    const duplicado =
      input.clientRef &&
      typeof e === "object" &&
      e !== null &&
      (e as { code?: string }).code === "P2002";
    if (duplicado) {
      const jaExiste = await db.order.findUnique({
        where: {
          companyId_clientRef: { companyId: company.id, clientRef: input.clientRef! },
        },
        select: { id: true, number: true },
      });
      if (jaExiste) {
        return NextResponse.json(
          { ok: true, orderId: jaExiste.id, number: jaExiste.number, jaRegistrado: true },
          { status: 200 }
        );
      }
    }
    throw e;
  }

  // Pedido que nasceu SOLTO — cliente de sempre cujo cartão aberto o intake
  // reaproveitou (e por isso não amarrou), ou política da loja sem criação
  // automática — ganha o cartão aqui: reaproveita a negociação aberta livre
  // ou cria uma. Sem isso, pagar esse pedido nunca fechava nada no funil.
  const cartao =
    order.opportunityId ?? (await garantirCartaoDoPedido(company.id, order.id));
  // o valor do cartão no funil acompanha o pedido (a oportunidade criada
  // pelo intake nascia com R$ 0 e a coluna não batia com Pedidos)
  await syncOpportunityValue(company.id, cartao, order.netTotal);
  // e o cartão ANDA: pedido existe → pelo menos "Pedido em negociação" (o
  // reaproveitado ficava parado em "Primeiro contato" com pedido amarrado)
  await avancarFunil(
    company.id,
    customerId,
    order.status === "AGUARDANDO_PAGAMENTO" ? "PAGAMENTO" : "NEGOCIACAO",
    cartao
  );

  // a reserva some do estoque dos outros canais no mesmo instante.
  // Jueri desconta pelo que foi SEGURADO (reserva parcial: pediu 10, havia 4
  // → desconta 4); a Nuvemshop espelha o número absoluto, então basta o id.
  const variantIds = order.items
    .map((i) => i.variantId)
    .filter((v): v is string => !!v);
  if (variantIds.length > 0) {
    espelharEstoqueSemQuebrar(company.id, variantIds);
  }
  if (seguradas.length > 0) {
    espelharJueriSemQuebrar(
      company.id,
      seguradas.map((s) => ({ variantId: s.variantId, delta: -s.quantity }))
    );
  }

  // AVISO NA HORA: sino + push. Sem isso, o pedido do catálogo só era
  // descoberto se alguém abrisse a tela Pedidos por acaso — e foi assim que
  // uma venda ficou horas parada enquanto a cliente esperava resposta.
  await notifyNovoPedido({
    companyId: company.id,
    orderId: order.id,
    orderNumber: orderNumber(order.number),
    sellerId: orderSellerId,
    convId: conversationId,
    customerName: displayName || "Cliente do catálogo",
    pieces: totalPieces,
    total: brl(subtotal),
  }).catch(() => {});

  // PORTA ÚNICA DO FINANCEIRO (RN-033): pedido do catálogo aguardando
  // pagamento já nasce como conta a receber (orçamento não vira nada)
  sincronizarPedidoSemQuebrar(order.id);

  // A MENSAGEM DE VERDADE CHEGOU DE OUTRO WHATSAPP ENQUANTO O PEDIDO NASCIA?
  // (RN-097) O webhook viu a bolha do catálogo, mas o pedido ainda não
  // existia e ele não pôde fundir. Agora existe: o cadastro que nasceu com o
  // telefone digitado é juntado no do WhatsApp — DEPOIS da resposta (a
  // vitrine espera este 201 para abrir o wa.me, RN-010, e a trava pelo texto
  // pode estar com o webhook), e sem nunca derrubar o pedido.
  after(() =>
    juntarDepoisDoPedido({
      companyId: company.id,
      customerId,
      texto: input.message,
      bolhaDoCatalogoId,
    })
  );

  return NextResponse.json(
    { ok: true, orderId: order.id, number: order.number },
    { status: 201 }
  );
}
