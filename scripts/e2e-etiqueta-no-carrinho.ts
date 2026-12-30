/**
 * PROVA DE PONTA A PONTA — a nota que já está no carrinho do Melhor Envio e a
 * trava da compra da etiqueta (RN-016), contra um Postgres DE VERDADE (nunca
 * o de produção). O Melhor Envio é de MENTIRA (fetch trocado): o que se prova
 * aqui é o que depende do banco — a trava tomada por duas compras ao mesmo
 * tempo, a trava que vence, a loja vizinha, e a limpeza do carrinho que não
 * toca o envio que consta aqui como comprado. Apaga as lojas no fim.
 *
 *   DATABASE_URL="postgresql://…" npx tsx scripts/e2e-etiqueta-no-carrinho.ts
 */
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { meBuyShipment } from "@/lib/melhorenvio";
import { tomarTravaDaCompra, soltarTravaDaCompra, MS_DA_TRAVA } from "@/lib/envios/trava-da-compra";

const ok = (t: string) => console.log(`  ✅ ${t}`);
const falha = (t: string) => {
  console.log(`  ❌ ${t}`);
  process.exitCode = 1;
};
const conferir = (cond: boolean, t: string) => (cond ? ok(t) : falha(t));

const chave = "35240114200166000187550010000000015123456789";
const FRASE =
  "Esta chave de NF-e já está em outro item do seu carrinho. Remova o envio duplicado ou informe uma nova chave.";

// ---- Melhor Envio de mentira ----------------------------------------------
let carrinho: Array<{ id: string; status?: string; invoice: { key: string } }> = [];
const apagados: string[] = [];
let criados = 0;
const json = (status: number, b: unknown) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const metodo = init?.method ?? "GET";
  if (path.endsWith("/me/cart") && metodo === "GET") return json(200, { data: carrinho, last_page: 1 });
  if (path.endsWith("/me/cart") && metodo === "POST") {
    const corpo = JSON.parse(String(init?.body ?? "{}")) as { options?: { invoice?: { key?: string } } };
    const k = corpo.options?.invoice?.key ?? "";
    if (k && carrinho.some((i) => i.invoice.key === k)) return json(422, { message: FRASE });
    const id = `novo-${++criados}`;
    carrinho.push({ id, status: "pending", invoice: { key: k } });
    return json(200, { id, price: 41.5 });
  }
  if (metodo === "DELETE") {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    apagados.push(id);
    carrinho = carrinho.filter((i) => i.id !== id);
    return json(200, {});
  }
  if (path.endsWith("/me/shipment/checkout")) {
    carrinho = []; // pago: sai do carrinho
    return json(200, {});
  }
  if (path.endsWith("/me/shipment/print")) return json(200, { url: "https://etiqueta" });
  return json(200, {});
}) as typeof fetch;

async function main() {
  await db.company.deleteMany({ where: { slug: { startsWith: "loja-carrinho-" } } });
  const marca = Date.now();
  const loja = await db.company.create({
    data: { name: `Loja Carrinho ${marca}`, slug: `loja-carrinho-${marca}`, shippingEnabled: true },
  });
  const vizinha = await db.company.create({
    data: { name: `Loja Vizinha ${marca}`, slug: `loja-carrinho-v-${marca}` },
  });
  await db.melhorEnvioConnection.create({
    data: { companyId: loja.id, accessToken: encryptSecret("token-de-mentira") },
  });
  const cliente = await db.customer.create({
    data: { companyId: loja.id, name: "Cliente Carrinho", phone: `5511${String(marca).slice(-8)}`, origin: "MANUAL" },
  });
  let numero = 0;
  const novoPedido = () =>
    db.order.create({
      data: {
        companyId: loja.id,
        customerId: cliente.id,
        number: ++numero,
        status: "PAGO",
        subtotal: 60,
        netTotal: 60,
        total: 60,
        paidAt: new Date(),
      },
    });
  const pessoa = {
    name: "Loja",
    cpf: "04565718766",
    cnpj: null,
    phone: null,
    email: null,
    zip: "01000000",
    street: "Rua A",
    number: "1",
    complement: null,
    district: "Centro",
    city: "São Paulo",
    state: "SP",
  };
  const compra = {
    companyId: loja.id,
    serviceId: 1,
    from: pessoa,
    to: { ...pessoa, name: "Cliente" },
    items: [{ name: "Regata", quantity: 2, unitPrice: 30 }],
    weightKg: 1,
    insuranceValue: 60,
    orderLabel: "Pedido #1",
    nfeKey: chave,
  };

  console.log("\n1) A trava da compra, no banco de verdade");
  const p1 = await novoPedido();
  const juntas = await Promise.all(
    Array.from({ length: 8 }, () => tomarTravaDaCompra(p1.id, loja.id))
  );
  conferir(juntas.filter(Boolean).length === 1, `8 compras ao mesmo tempo: só UMA toma a trava (${juntas.filter(Boolean).length})`);
  conferir(!(await tomarTravaDaCompra(p1.id, loja.id)), "com a trava tomada, a seguinte é recusada");
  await soltarTravaDaCompra(p1.id);
  conferir(await tomarTravaDaCompra(p1.id, loja.id), "solta, a próxima passa");
  conferir(!(await tomarTravaDaCompra(p1.id, vizinha.id)), "a loja vizinha não trava pedido desta loja");
  await db.order.update({
    where: { id: p1.id },
    data: { etiquetaCompraEm: new Date(Date.now() - MS_DA_TRAVA - 5_000) },
  });
  conferir(await tomarTravaDaCompra(p1.id, loja.id), "trava esquecida (função cortada) vence sozinha");
  await db.order.update({
    where: { id: p1.id },
    data: { etiquetaCompraEm: new Date(Date.now() - MS_DA_TRAVA + 30_000) },
  });
  conferir(!(await tomarTravaDaCompra(p1.id, loja.id)), "trava ainda no prazo segura");
  await soltarTravaDaCompra(p1.id);

  console.log("\n2) A sobra no carrinho é tirada e a compra sai");
  carrinho = [
    { id: "sobra", status: "pending", invoice: { key: chave } },
    { id: "de-outro-pedido", status: "pending", invoice: { key: "1".repeat(44) } },
  ];
  apagados.length = 0;
  const r1 = await meBuyShipment(compra);
  conferir(r1.ok === true, "a compra deu certo depois da limpeza");
  conferir(apagados.join() === "sobra", `só a sobra DESTA nota saiu do carrinho (${apagados.join() || "nada"})`);

  console.log("\n3) O envio que consta aqui como comprado NÃO é tirado");
  const p2 = await novoPedido();
  await db.shipping.create({
    data: { orderId: p2.id, meOrderId: `pago-${marca}`, meStatus: "GERANDO" },
  });
  carrinho = [{ id: `pago-${marca}`, invoice: { key: chave } }];
  apagados.length = 0;
  const r2 = await meBuyShipment(compra);
  conferir(r2.ok === false, "a compra é recusada, sem pagar");
  conferir(apagados.length === 0, "nada foi apagado no Melhor Envio");
  conferir(
    !r2.ok && /carrinho/i.test(r2.error) && !/CNPJ/.test(r2.error),
    "a frase fala do carrinho, sem o conselho do CNPJ"
  );

  console.log("\n4) A etiqueta CANCELADA aqui não protege a sobra de mesmo id");
  await db.shipping.update({ where: { orderId: p2.id }, data: { meStatus: "CANCELADO" } });
  carrinho = [{ id: `pago-${marca}`, invoice: { key: chave } }];
  apagados.length = 0;
  const r3 = await meBuyShipment(compra);
  conferir(r3.ok === true && apagados.length === 1, "tirou a sobra e comprou");

  console.log("\n5) Item que o Melhor Envio diz que já foi pago não é tocado");
  carrinho = [{ id: "liberado", status: "released", invoice: { key: chave } }];
  apagados.length = 0;
  const r4 = await meBuyShipment(compra);
  conferir(r4.ok === false && apagados.length === 0, "recusa, e nada é apagado");

  await db.company.deleteMany({ where: { id: { in: [loja.id, vizinha.id] } } });
  console.log(process.exitCode ? "\n❌ FALHOU\n" : "\n✅ Tudo conferido\n");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
