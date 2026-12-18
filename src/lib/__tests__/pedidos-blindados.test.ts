import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { liquidoDosMovimentos } from "../estoque-do-pedido";
import { reservarOQueTiver } from "../reservations";
import { ehCorridaDeNumero, comNumeroUnico } from "../numero-do-pedido";

/**
 * BLINDAGENS DO MÓDULO PEDIDOS (auditoria preventiva de 05/08/2026).
 *
 * Seis achados graves, uma raiz comum: dinheiro e estoque mexidos sem
 * transação, sem trava de corrida e devolvendo pela quantidade do ITEM em
 * vez do que realmente saiu. Estes testes guardam as regras novas:
 *
 *  1. devolução de estoque = LIVRO DE MOVIMENTOS (saiu − voltou), nunca a
 *     quantidade do item;
 *  2. reserva parcial grava movimento só do que FOI segurado;
 *  3. corrida de número de pedido → INSISTIR (e só nela);
 *  4. mudança de status / liquidação de Pix são transacionais com trava;
 *  5. webhook que falha responde ERRO (para o gateway reenviar).
 */

const raiz = process.cwd();
const ler = (rel: string) => readFileSync(join(raiz, rel), "utf8");

// ---------------------------------------------------------------------------
describe("devolução pelo livro de movimentos (o que SAIU de verdade)", () => {
  it("saiu − voltou, por variação; só positivos ficam", () => {
    const net = liquidoDosMovimentos([
      { variantId: "a", type: "SAIDA", quantity: 10 },
      { variantId: "a", type: "ENTRADA", quantity: 4 },
      { variantId: "b", type: "SAIDA", quantity: 2 },
    ]);
    expect(net.get("a")).toBe(6);
    expect(net.get("b")).toBe(2);
  });

  it("depois de devolver tudo, o líquido zera — devolver de novo devolve NADA (idempotente)", () => {
    const net = liquidoDosMovimentos([
      { variantId: "a", type: "SAIDA", quantity: 5 },
      { variantId: "a", type: "ENTRADA", quantity: 5 },
    ]);
    expect(net.size).toBe(0);
  });

  it("AJUSTE manual não pertence ao pedido e fica fora da conta", () => {
    const net = liquidoDosMovimentos([
      { variantId: "a", type: "SAIDA", quantity: 3 },
      { variantId: "a", type: "AJUSTE", quantity: 100 },
      { variantId: null, type: "SAIDA", quantity: 9 },
    ]);
    expect(net.get("a")).toBe(3);
    expect(net.size).toBe(1);
  });

  it("a exclusão e o cancelamento usam o livro, não a quantidade do item", () => {
    expect(ler("src/lib/order-actions.ts")).toContain("baixasLiquidasDoPedido");
    expect(ler("src/app/api/orders/[id]/route.ts")).toContain(
      "devolverEstoqueDoPedido"
    );
  });
});

// ---------------------------------------------------------------------------
describe("reserva parcial: o movimento gravado é o que FOI segurado", () => {
  /** banco de mentira: um mapa de estoque com a baixa condicionada real */
  function bancoComEstoque(estoque: Record<string, number>) {
    return {
      productVariant: {
        updateMany: async (args: {
          where: { id: string; stock?: { gte: number } };
          data: { stock: { decrement: number } };
        }) => {
          const atual = estoque[args.where.id] ?? 0;
          if (args.where.stock && atual < args.where.stock.gte) return { count: 0 };
          estoque[args.where.id] = atual - args.data.stock.decrement;
          return { count: 1 };
        },
        findUnique: async (args: { where: { id: string } }) => ({
          stock: estoque[args.where.id] ?? 0,
        }),
      },
    };
  }

  it("pediu 10, havia 4: segura 4 (não 10) e anota a falta", async () => {
    const estoque = { v1: 4 };
    const r = await reservarOQueTiver(bancoComEstoque(estoque), [
      { variantId: "v1", quantity: 10, label: "Blusa (Preto M)" },
    ]);
    expect(r.seguradas).toEqual([{ variantId: "v1", quantity: 4 }]);
    expect(r.faltas).toEqual([
      { variantId: "v1", label: "Blusa (Preto M)", pedido: 10, disponivel: 4 },
    ]);
    expect(estoque.v1).toBe(0);
  });

  it("tinha tudo: segura a quantidade cheia, sem falta", async () => {
    const r = await reservarOQueTiver(bancoComEstoque({ v1: 8 }), [
      { variantId: "v1", quantity: 5, label: "Blusa" },
    ]);
    expect(r.seguradas).toEqual([{ variantId: "v1", quantity: 5 }]);
    expect(r.faltas).toEqual([]);
  });

  it("esgotado: nada segurado, falta anotada", async () => {
    const r = await reservarOQueTiver(bancoComEstoque({ v1: 0 }), [
      { variantId: "v1", quantity: 3, label: "Blusa" },
    ]);
    expect(r.seguradas).toEqual([]);
    expect(r.faltas).toEqual([{ variantId: "v1", label: "Blusa", pedido: 3, disponivel: 0 }]);
  });

  it("catálogo e liquidação de Pix gravam movimento pelas SEGURADAS", () => {
    expect(ler("src/app/api/catalog/order/route.ts")).toContain(
      "reserva.seguradas"
    );
    expect(ler("src/lib/settle-order.ts")).toContain("seguradas.map");
  });
});

// ---------------------------------------------------------------------------
describe("corrida do número do pedido: perder = tentar de novo", () => {
  const corrida = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
    code: "P2002",
    clientVersion: "6.0.0",
    meta: { target: ["companyId", "number"] },
  });
  const protocoloDuplicado = new Prisma.PrismaClientKnownRequestError(
    "Unique constraint",
    {
      code: "P2002",
      clientVersion: "6.0.0",
      meta: { target: ["companyId", "clientRef"] },
    }
  );

  it("só a corrida DE NÚMERO é reconhecida", () => {
    expect(ehCorridaDeNumero(corrida)).toBe(true);
    // o P2002 do protocolo do catálogo tem tratamento próprio (idempotência)
    expect(ehCorridaDeNumero(protocoloDuplicado)).toBe(false);
    expect(ehCorridaDeNumero(new Error("qualquer coisa"))).toBe(false);
  });

  it("perdeu a corrida uma vez, ganha na segunda", async () => {
    let chamadas = 0;
    const criado = await comNumeroUnico(async () => {
      chamadas++;
      if (chamadas === 1) throw corrida;
      return "pedido-42";
    });
    expect(criado).toBe("pedido-42");
    expect(chamadas).toBe(2);
  });

  it("outros erros sobem intactos, sem repetir a criação", async () => {
    let chamadas = 0;
    await expect(
      comNumeroUnico(async () => {
        chamadas++;
        throw protocoloDuplicado;
      })
    ).rejects.toBe(protocoloDuplicado);
    expect(chamadas).toBe(1);
  });

  it("desiste depois de 3 tentativas (não fica em laço)", async () => {
    let chamadas = 0;
    await expect(
      comNumeroUnico(async () => {
        chamadas++;
        throw corrida;
      })
    ).rejects.toBe(corrida);
    expect(chamadas).toBe(3);
  });

  it("as três portas de criação insistem: painel, catálogo e Nuvemshop", () => {
    expect(ler("src/app/api/orders/route.ts")).toContain("comNumeroUnico");
    expect(ler("src/app/api/catalog/order/route.ts")).toContain("comNumeroUnico");
    expect(ler("src/lib/nuvemshop.ts")).toContain("comNumeroUnico");
  });
});

// ---------------------------------------------------------------------------
describe("mudança de status e liquidação de Pix: transacionais e com trava", () => {
  const rota = ler("src/app/api/orders/[id]/route.ts");
  const settle = ler("src/lib/settle-order.ts");

  it("a transição de status trava no status LIDO (concorrente ganha 409)", () => {
    expect(rota).toContain("StatusMudou");
    expect(rota).toContain("status: order.status");
    expect(rota).toContain("O pedido acabou de ser alterado por outra pessoa");
  });

  it("o Pix confirmado liquida numa transação, com trava e folga de tempo", () => {
    expect(settle).toContain("$transaction");
    expect(settle).toContain("CorridaNoSettle");
    expect(settle).toContain("timeout: 30_000");
    // a baixa é condicionada — nunca decremento cego que ficava negativo
    expect(settle).toContain("reservarOQueTiver");
    expect(settle).not.toContain("stock: 0");
  });

  it("o valor PAGO é conferido: pagou menos que o pedido custa → NÃO liquida", () => {
    expect(settle).toContain("valorPago");
    expect(settle).toContain("NÃO foi marcado como pago");
    // o webhook do MP passa o valor que realmente entrou
    expect(ler("src/app/api/mercadopago/webhook/[token]/route.ts")).toContain(
      "payment?.transaction_amount"
    );
  });

  it("pedido editado invalida a cobrança Pix antiga (o QR velho não paga o pedido novo)", () => {
    // MP e InfinitePay: o link/QR do valor antigo para de valer (11/08/2026)
    expect(rota).toContain('provider: { in: ["MERCADO_PAGO", "INFINITEPAY"] }');
    expect(rota).toContain("a cobrança Pix/cartão anterior foi invalidada");
  });
});

// ---------------------------------------------------------------------------
describe("integrações espelham TODA mexida de estoque (uma venda, uma baixa)", () => {
  const rota = ler("src/app/api/orders/[id]/route.ts");

  it("edição de itens e exclusão avisam Nuvemshop/Jueri", () => {
    // edição: os deltas EFETIVOS (o que de fato saiu/voltou — Lote 3);
    // exclusão: o que foi devolvido (aviso compartilhado com o DELETE do funil)
    expect(rota).toContain("efetivos.map((e) => e.variantId)");
    expect(rota).toContain("avisarIntegracoesDaDevolucao(user.companyId, devolvidas)");
    expect(ler("src/lib/order-actions.ts")).toContain(
      "devolvidas.map((d) => d.variantId)"
    );
  });
});

// ---------------------------------------------------------------------------
describe("webhook da Nuvemshop: falha NUNCA vira 200 mudo", () => {
  const webhook = ler("src/app/api/nuvemshop/webhook/route.ts");

  it("erro ao processar → 500 (a Nuvemshop reenvia) + registro no Saúde", () => {
    expect(webhook).toContain("status: 500");
    expect(webhook).toContain("logServerError");
  });
});

// ---------------------------------------------------------------------------
// LOTE 2 — os achados MÉDIOS da mesma auditoria.
// ---------------------------------------------------------------------------
describe("edição de pedido: corrida não deixa estoque negativo (M7/M8)", () => {
  const rota = ler("src/app/api/orders/[id]/route.ts");

  it("baixar MAIS estoque na edição é condicionado ao saldo (gte)", () => {
    // pela reserva condicional (`reservarOQueTiver`: `stock >= pedido`, e a
    // parcial também condicionada) — nunca um decremento cego
    expect(rota).toContain("await reservarOQueTiver(tx, [{ variantId, quantity: baixar, label }], livres)");
    expect(rota).not.toMatch(/stock: \{ decrement: baixar \}/);
    // a corrida (a peça acabou entre a janela e o clique) desfaz a edição e
    // pergunta de novo, com os números de agora (RN-075)
    expect(rota).toContain("throw new ExtrasSemCiencia([");
  });

  it("a mudança de status usa os itens ATUAIS (editados na mesma chamada)", () => {
    expect(rota).toContain("itensParaEstoque");
  });
});

describe("vendedor da venda: ativo, comercial e nunca ausente em pedido pago (M12)", () => {
  const rota = ler("src/app/api/orders/[id]/route.ts");

  it("usuário inativo ou do Suporte não pode ser o vendedor", () => {
    expect(rota).toContain('role: { not: "SUPPORT" }');
    expect(rota).toContain("active: true,");
  });

  it("não dá para tirar a dona de um pedido pago", () => {
    expect(rota).toContain("Pedido pago (ou entregue a receber) precisa de um vendedor");
  });

  it("perfil Suporte não cria pedido (venda é ato comercial)", () => {
    expect(ler("src/app/api/orders/route.ts")).toContain(
      "Perfil Suporte não cria pedidos"
    );
  });
});

describe("reabrir e editar mantêm o dinheiro coerente (menores)", () => {
  const rota = ler("src/app/api/orders/[id]/route.ts");

  it("sair de CANCELADO devolve a cobrança estornada para PENDENTE", () => {
    expect(rota).toContain('status: "ESTORNADO" },');
    expect(rota).toContain('data: { status: "PENDENTE", paidAt: null }');
  });

  it("frete editado atualiza o custo do painel de Envio (nos dois caminhos)", () => {
    expect(rota.split("data: { cost: totals.shippingFee }").length).toBe(3);
  });

  it("a venda registra o VALOR VENDIDO (sem frete) em todos os caminhos", () => {
    expect(rota).toContain("atual?.netTotal ?? order.netTotal");
    expect(ler("src/lib/settle-order.ts")).toContain("total: order.netTotal");
  });
});

describe("excluir pedido não apaga trabalho alheio (M9 + menores)", () => {
  it("negociação que JÁ EXISTIA volta ao funil; só a nascida com o pedido sai", () => {
    const rota = ler("src/app/api/orders/[id]/route.ts");
    expect(rota).toContain("nasceuComOPedido");
    expect(rota).toContain("reopenLinkedOpportunity(user.companyId, oppReaberta)");
  });

  it("cliente do catálogo com conversa de WhatsApp NUNCA é apagado junto", () => {
    expect(ler("src/lib/order-actions.ts")).toContain("temConversa");
  });
});

describe("dinheiro sem centavo fantasma (M10)", () => {
  it("catálogo e Nuvemshop arredondam as somas (round2)", () => {
    expect(ler("src/app/api/catalog/order/route.ts")).toContain(
      "round2(lines.reduce"
    );
    expect(ler("src/lib/nuvemshop.ts")).toContain("round2(lines.reduce");
  });
});

describe("rotas pesadas com fôlego e PDF leve (M11)", () => {
  it("edição de pedido e romaneio declaram maxDuration", () => {
    expect(ler("src/app/api/orders/[id]/route.ts")).toContain(
      "export const maxDuration"
    );
    expect(ler("src/app/api/orders/[id]/pdf/route.ts")).toContain(
      "export const maxDuration"
    );
  });

  it("o romaneio busca o conteúdo SÓ das fotos escolhidas", () => {
    const pdf = ler("src/app/api/orders/[id]/pdf/route.ts");
    // 1º passo sem `url:`; conteúdo depois, filtrado pelas escolhidas
    expect(pdf).toContain("select: { id: true, productId: true, color: true }");
    expect(pdf).toContain("idsEscolhidos");
  });
});

describe("pedido colado do WhatsApp: preço IGUAL ao do catálogo", () => {
  it("leitor e catálogo usam a MESMA régua de preço (catalogPrice)", () => {
    const leitor = ler("src/app/api/orders/ler-mensagem/route.ts");
    const catalogo = ler("src/app/api/catalog/order/route.ts");
    // Decisão do dono (05/08/2026): o pedido colado vale o preço do
    // catálogo. Desde que a loja pode escolher varejo OU atacado na vitrine,
    // o invariante é os dois usarem a MESMA régua — catalogPrice().
    // desde 17/12/2026 (RN-118) a régua olha o preço DO TAMANHO, nos dois
    expect(leitor).toContain("catalogPrice(precosDoTamanho(produto, variante), modoPreco)");
    expect(leitor).toContain("catalogPriceMode");
    // desde 17/08/2026 o modo pode vir do LINK (tabela de preço) em vez de
    // só da loja — mas a régua continua sendo a mesma função
    expect(catalogo).toContain("catalogPrice(p, modoDePreco)");
    expect(catalogo).toContain("modoValido(company.catalogPriceMode)");
    expect(catalogo).toContain("precoVitrine(precosDoTamanho(product, variant))");
  });
});

describe("a tela do pedido respeita a visibilidade ANTES dos efeitos (menor)", () => {
  it("religar/consertar itens só roda em pedido que o usuário pode ver", () => {
    const page = ler("src/app/(app)/pedidos/[id]/page.tsx");
    // A conferência deixou de ser uma consulta só dela (20/08/2026, por
    // velocidade): quem barra é a própria leitura do pedido, filtrada por
    // orderScope. O invariante é o mesmo — o `notFound()` vem ANTES de
    // qualquer conserto, então a vendedora que abre o pedido de uma colega
    // cai no 404 sem disparar escrita nenhuma.
    expect(page).toContain("where: { id, ...orderScope(user) }");
    const barreira = page.indexOf("notFound();");
    expect(barreira).toBeGreaterThan(-1);
    for (const conserto of [
      "religarItensDoPedido(id",
      "gravarRetratoDosItens(itensParaGravar",
    ]) {
      expect(page.indexOf(conserto), `${conserto} não está na tela`).toBeGreaterThan(-1);
      expect(
        page.indexOf(conserto),
        `${conserto} roda ANTES da régua de visibilidade`
      ).toBeGreaterThan(barreira);
    }
  });

  it("item órfão é religado ANTES de desenhar (o aviso falso mandava apagar a linha)", () => {
    // Achado da revisão (20/08/2026): adiar a religação para depois da
    // entrega fazia a primeira abertura mostrar "estoque 0" e o aviso âmbar
    // "peça não está mais no catálogo — apague a linha". Conselho falso E
    // destrutivo, justo no caso que a religação existe para consertar.
    const page = ler("src/app/(app)/pedidos/[id]/page.tsx");
    const religa = page.indexOf("religarItensDoPedido(id");
    const desenha = page.indexOf("return (");
    expect(religa).toBeGreaterThan(-1);
    expect(religa, "religação caiu para depois do desenho da tela").toBeLessThan(desenha);
    // e é awaited na frente da tela (não pode estar dentro do after)
    expect(page).toContain("await religarItensDoPedido(id, user.companyId)");
    // relê o pedido depois de religar, senão a tela desenha o estado velho
    expect(page).toContain("if (religados > 0) order = (await lerPedido()) ?? order;");
  });

  it("a tela do pedido carrega tudo numa ida só ao banco (velocidade)", () => {
    // Relato do dono (20/08/2026): abrir um pedido demorava no celular e no
    // computador. Não era consulta lenta — eram SEIS idas ao banco em fila,
    // e o banco fica longe. Se alguém voltar a enfileirar `await db.` antes
    // da leitura principal, o problema volta sem ninguém perceber.
    const page = ler("src/app/(app)/pedidos/[id]/page.tsx");
    const miolo = page.slice(
      page.indexOf("export default async function"),
      page.indexOf("notFound();")
    );
    const idasSoltas = miolo.match(/await db\./g) ?? [];
    expect(idasSoltas.length, "consulta em fila antes da leitura principal").toBe(0);
    expect(miolo).toContain("await Promise.all([");
  });
});

// ---------------------------------------------------------------------------
describe("o histórico de pedidos é PARA SEMPRE: a lista pagina, não corta", () => {
  // Relato real (18/08/2026): a lista mostrava só os 100 mais recentes, sem
  // caminho para os anteriores — pedido antigo parecia APAGADO e a vendedora
  // só achava pela busca. O teto por página pode existir (desempenho), mas
  // nunca de novo como corte mudo: tem que haver navegação e a conta total.
  const lista = ler("src/app/(app)/pedidos/page.tsx");
  it("a consulta usa skip por página (o take sozinho era o corte mudo)", () => {
    expect(lista).toContain("skip: (p - 1) * POR_PAGINA");
    expect(lista).toContain("take: POR_PAGINA");
  });
  it("a ordenação tem desempate estável (nº do pedido), senão empate de data esconde pedido entre páginas", () => {
    expect(lista).toContain('{ number: "desc" as const }');
  });
  it("a tela mostra o total e o caminho para os pedidos antigos", () => {
    expect(lista).toContain("Mais antigos");
    expect(lista).toContain("totalFiltrado");
  });
});

// ---------------------------------------------------------------------------
describe("desconto global (ADR-013) não reescreve pedido antigo de carona", () => {
  // A tela reenvia desconto/acréscimo mesmo quando só o frete mudou. Sem a
  // trava, um ajuste de frete recalculava o desconto % gravado pela regra
  // nova e mudava o faturamento de pedido pago de mês fechado.
  const rota = ler("src/app/api/orders/[id]/route.ts");
  it("ajustes enviados iguais aos gravados → dinheiro gravado fica intacto", () => {
    expect(rota).toContain("descontoIntacto");
    expect(rota).toContain("acrescimoIntacto");
    // RN-074: o atalho parte do valor ANTES do crédito de troca (gravado +
    // crédito) e o crédito sai de novo sob a trava — o valor vendido volta
    // exatamente o gravado; nada é recalculado pela regra nova
    expect(rota).toContain("netTotal: round2(order.netTotal + order.creditoTroca)");
    expect(ler("src/lib/troca/credito.ts")).toContain("const netTotal = round2(t.netTotal - credito)");
  });
  it("a fórmula nova mora só no computeOrderTotals (base do desconto = produtos + acréscimo)", () => {
    expect(ler("src/lib/orders.ts")).toContain("baseDesconto");
  });
});
