/**
 * PROVA DE PONTA A PONTA — o pedido anda pela DATA de postagem quando a
 * palavra do Melhor Envio não é uma das conhecidas (22/12/2026), contra um
 * Postgres DE VERDADE (nunca o de produção).
 *
 * Relato do dono: pacote postado ("Postado no Ponto Parceiro" no painel do
 * Melhor Envio) e o pedido seguia em "Separação". Aqui:
 *  1. palavra desconhecida COM data de postagem → envio POSTADO, pedido
 *     ENVIADO, com a data da transportadora e a linha no histórico;
 *  2. palavra desconhecida SEM data → nada muda (só a consulta é carimbada);
 *  3. "released" sem data (etiqueta nova) → nada muda;
 *  4. palavra desconhecida com data, pedido NÃO PAGO → o pedido não anda;
 *  5. palavra desconhecida com data de ENTREGA → ENTREGUE;
 *  6. repetir a mesma resposta não escreve duas vezes.
 * Apaga a loja no fim.
 *
 *   DATABASE_URL="postgresql://…" npx tsx scripts/e2e-rastreio-pela-data.ts
 */
import { db } from "@/lib/db";
import { aplicarRastreio } from "@/lib/rastreio";

const ok = (t: string) => console.log(`  ✅ ${t}`);
const falha = (t: string) => {
  console.log(`  ❌ ${t}`);
  process.exitCode = 1;
};
const igual = (a: unknown, b: unknown, t: string) =>
  JSON.stringify(a) === JSON.stringify(b)
    ? ok(t)
    : falha(`${t} — esperado ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`);

async function main() {
  await db.company.deleteMany({ where: { slug: { startsWith: "loja-rastreio-data-" } } });
  const marca = Date.now();
  const loja = await db.company.create({
    data: { name: `Loja Rastreio ${marca}`, slug: `loja-rastreio-data-${marca}`, shippingEnabled: true },
  });
  const cliente = await db.customer.create({
    data: { companyId: loja.id, name: "Cliente Rastreio", phone: `5511${String(marca).slice(-8)}`, origin: "MANUAL" },
  });
  let numero = 0;
  const caso = async (status: "SEPARACAO" | "AGUARDANDO_PAGAMENTO") => {
    const pedido = await db.order.create({
      data: {
        companyId: loja.id,
        customerId: cliente.id,
        number: ++numero,
        status,
        subtotal: 100,
        netTotal: 100,
        total: 100,
        paidAt: status === "SEPARACAO" ? new Date() : null,
      },
    });
    const envio = await db.shipping.create({
      data: { orderId: pedido.id, meOrderId: `me-${marca}-${numero}`, meStatus: "ETIQUETA" },
    });
    return { pedido, envio };
  };
  const aplicar = (
    c: Awaited<ReturnType<typeof caso>>,
    tracking: { status: string | null; postedAt?: Date | null; deliveredAt?: Date | null }
  ) =>
    aplicarRastreio({
      companyId: loja.id,
      envio: {
        id: c.envio.id,
        orderId: c.pedido.id,
        meStatus: c.envio.meStatus,
        trackingCode: null,
        shippedAt: null,
        deliveredAt: null,
        publicCode: null,
      },
      tracking: { tracking: null, ...tracking },
    });
  const ler = async (c: Awaited<ReturnType<typeof caso>>) => ({
    pedido: (await db.order.findUnique({ where: { id: c.pedido.id }, select: { status: true } }))?.status,
    envio: await db.shipping.findUnique({
      where: { id: c.envio.id },
      select: { meStatus: true, shippedAt: true, deliveredAt: true, trackedAt: true },
    }),
    historico: await db.orderEvent.count({ where: { orderId: c.pedido.id, type: "ENVIO" } }),
  });

  const postou = new Date(Date.now() - 2 * 3_600_000);

  console.log("\n1) Palavra desconhecida COM data de postagem → o pedido em separação vira Enviado");
  const a = await caso("SEPARACAO");
  await aplicar(a, { status: "palavra-nova", postedAt: postou });
  let r = await ler(a);
  igual(r.envio?.meStatus, "POSTADO", "o envio virou POSTADO");
  igual(r.pedido, "ENVIADO", "o pedido virou ENVIADO");
  igual(r.envio?.shippedAt?.toISOString(), postou.toISOString(), "a data de saída é a da transportadora");
  igual(r.historico, 1, "uma linha no histórico do pedido");

  console.log("\n6) A mesma resposta de novo não escreve duas vezes");
  await aplicar(a, { status: "palavra-nova", postedAt: postou });
  r = await ler(a);
  igual(r.pedido, "ENVIADO", "segue ENVIADO");
  igual(r.historico, 1, "segue UMA linha no histórico");

  console.log("\n2) Palavra desconhecida SEM data → nada muda");
  const b = await caso("SEPARACAO");
  await aplicar(b, { status: "palavra-nova" });
  r = await ler(b);
  igual(r.envio?.meStatus, "ETIQUETA", "o envio segue ETIQUETA");
  igual(r.pedido, "SEPARACAO", "o pedido segue em SEPARAÇÃO");
  igual(Boolean(r.envio?.trackedAt), true, "a consulta foi carimbada");

  console.log("\n3) Etiqueta nova ('released', sem data) → nada muda");
  const c = await caso("SEPARACAO");
  await aplicar(c, { status: "released", postedAt: null });
  r = await ler(c);
  igual([r.envio?.meStatus, r.pedido], ["ETIQUETA", "SEPARACAO"], "envio e pedido como estavam");

  console.log("\n4) Pedido NÃO PAGO com pacote postado → o envio anda, o pedido não");
  const d = await caso("AGUARDANDO_PAGAMENTO");
  await aplicar(d, { status: "palavra-nova", postedAt: postou });
  r = await ler(d);
  igual(r.envio?.meStatus, "POSTADO", "o envio virou POSTADO");
  igual(r.pedido, "AGUARDANDO_PAGAMENTO", "o pedido não virou venda sozinho");

  console.log("\n5) Palavra desconhecida com data de ENTREGA → Entregue");
  const e = await caso("SEPARACAO");
  await aplicar(e, { status: "palavra-nova", postedAt: postou, deliveredAt: new Date(Date.now() - 3_600_000) });
  r = await ler(e);
  igual([r.envio?.meStatus, r.pedido], ["ENTREGUE", "ENTREGUE"], "envio e pedido ENTREGUES");

  await db.company.delete({ where: { id: loja.id } });
  console.log(process.exitCode ? "\n❌ FALHOU" : "\n✅ TUDO CERTO");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
