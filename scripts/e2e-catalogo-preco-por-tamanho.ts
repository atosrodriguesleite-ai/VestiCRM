/**
 * PROVA DE PONTA A PONTA — o CATÁLOGO mostra e cobra por tamanho (RN-118,
 * etapa 2), contra o Postgres local e pela rota de verdade do pedido.
 *
 *   npx next dev -p 3999
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" APP_URL=http://127.0.0.1:3999 \
 *     npx tsx scripts/e2e-catalogo-preco-por-tamanho.ts
 *
 * O "Top Kesia" da Entre Linhas: Único a R$ 79,90 (o do modelo) e Plus a
 * R$ 89,90 (preço próprio). Confere o que a vitrine recebe (a MESMA leitura da
 * página, `acervoDaVitrine`), a página de verdade e o pedido gravado — no
 * varejo, com link de campanha, com catálogo de campanha e no link de atacado.
 * Cria a própria loja e a apaga no fim.
 */
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { acervoDaVitrine } from "@/lib/catalogo/acervo";

const ok = (t: string) => console.log(`  ✅ ${t}`);
const falha = (t: string) => {
  console.log(`  ❌ ${t}`);
  process.exitCode = 1;
};
const conferir = (cond: boolean, t: string) => (cond ? ok(t) : falha(t));

async function main() {
  const app = process.env.APP_URL ?? "http://127.0.0.1:3999";
  const marca = Date.now();
  const company = await db.company.create({
    data: {
      name: `Fitness Teste ${marca}`,
      slug: `fitness-${marca}`,
      whatsapp: "5511999990000",
      catalogPriceMode: "VAREJO",
      priceTablesEnabled: true,
    },
  });
  const foto = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const top = await db.product.create({
    data: {
      companyId: company.id,
      name: "Top Kesia",
      sku: `TOP-${marca}`,
      category: "Tops",
      retailPrice: 79.9,
      wholesalePrice: 50,
      minQuantity: 2,
      images: { create: [{ url: foto, order: 0 }] },
      variants: {
        create: [
          { color: "Preto", size: "Único 36/42", stock: 10 },
          { color: "Preto", size: "Plus 44/48", stock: 10, retailPrice: 89.9, wholesalePrice: 60 },
        ],
      },
    },
    include: { variants: true },
  });
  // a peça de quase toda loja: preço só no modelo
  const comum = await db.product.create({
    data: {
      companyId: company.id,
      name: "Regata Lisa",
      sku: `REG-${marca}`,
      category: "Regatas",
      retailPrice: 19.9,
      wholesalePrice: 15,
      images: { create: [{ url: foto, order: 0 }] },
      variants: { create: [{ color: "Preto", size: "P", stock: 10 }, { color: "Preto", size: "M", stock: 10 }] },
    },
  });
  const campanha = await db.trackCampaign.create({
    data: { companyId: company.id, name: "Dez por cento", slug: `dez-${marca}`, discount: 10 },
  });
  const promo = await db.promoCatalog.create({
    data: {
      companyId: company.id,
      name: "Queima",
      slug: `queima-${marca}`,
      discount: 20,
      products: { create: [{ productId: top.id }] },
    },
  });
  const link = await db.catalogLink.create({
    data: { companyId: company.id, name: "Atacado", code: `atc${marca}`, priceMode: "ATACADO" },
  });

  let n = 0;
  const pedir = async (extra: Record<string, unknown>, itens: { size: string; quantity: number }[]) => {
    n++;
    const r = await fetch(`${app}/api/catalog/order`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": `10.7.${marca % 200}.${n}` },
      body: JSON.stringify({
        company: company.slug,
        customer: { name: `Cliente ${n}`, phone: `(11) 9${String(80000000 + (marca % 1000000) * 10 + n).slice(0, 8)}` },
        message: `*Novo pedido — ${company.name}*\n\npedido ${n}`,
        items: itens.map((i) => ({ productId: top.id, color: "Preto", ...i })),
        clientRef: `cat-${marca.toString(36)}-${String(n).padStart(16, "p")}`,
        ...extra,
      }),
    });
    const corpo = (await r.json().catch(() => ({}))) as { orderId?: string };
    const pedido = corpo.orderId
      ? await db.order.findUnique({ where: { id: corpo.orderId }, include: { items: true } })
      : null;
    const unit = (size: string) => pedido?.items.find((i) => i.size === size)?.unitPrice;
    return { status: r.status, pedido, unit, corpo };
  };
  const tam = (acervo: Awaited<ReturnType<typeof acervoDaVitrine>>, id: string, size: string) =>
    acervo.find((p) => p.id === id)?.variants.find((v) => v.size === size);

  console.log("1) VAREJO: a vitrine recebe o preço do Plus; a peça comum não ganha campo nenhum");
  const varejo = await acervoDaVitrine(company, { modo: "VAREJO" });
  conferir(varejo.find((p) => p.id === top.id)?.precoCatalogo === 79.9, "o modelo segue R$ 79,90");
  conferir(tam(varejo, top.id, "Plus 44/48")?.preco === 89.9, "o Plus viaja com R$ 89,90");
  conferir(tam(varejo, top.id, "Único 36/42")?.preco === undefined, "o Único não leva preço (é o do modelo)");
  conferir(
    (varejo.find((p) => p.id === comum.id)?.variants ?? []).every((v) => !("preco" in v) && !("atacado" in v)),
    "a peça sem preço por tamanho chega exatamente como antes"
  );
  const html = await (await fetch(`${app}/catalogo/${company.slug}`)).text();
  conferir(html.includes("a partir de"), "a página de verdade escreve 'a partir de' no card");
  conferir(html.includes("89.9"), "o preço do Plus está nos dados da página");

  console.log("2) o pedido cobra cada tamanho pelo preço dele");
  const p2 = await pedir({}, [{ size: "Único 36/42", quantity: 1 }, { size: "Plus 44/48", quantity: 2 }]);
  conferir(p2.status === 201, `rota respondeu 201 (veio ${p2.status} ${JSON.stringify(p2.corpo)})`);
  conferir(p2.unit("Único 36/42") === 79.9 && p2.unit("Plus 44/48") === 89.9, `Único 79,90 e Plus 89,90 (vieram ${p2.unit("Único 36/42")} e ${p2.unit("Plus 44/48")})`);
  conferir(p2.pedido?.subtotal === 259.7, `subtotal 259,70 (veio ${p2.pedido?.subtotal})`);
  const cobranca = await db.payment.findFirst({ where: { orderId: p2.pedido?.id ?? "" } });
  conferir(!cobranca || Math.abs(cobranca.amount - (p2.pedido?.total ?? 0)) < 0.005, "a cobrança que nasce com o pedido tem o valor dele");

  console.log("3) link de CAMPANHA (10%): desconto em cima do preço de cada tamanho");
  const comDez = await acervoDaVitrine(company, { modo: "VAREJO", desconto: 10 });
  const plusDez = tam(comDez, top.id, "Plus 44/48");
  conferir(plusDez?.preco === 80.91 && plusDez?.precoCheio === 89.9, `a vitrine mostra Plus 80,91 (riscado 89,90) — veio ${plusDez?.preco}/${plusDez?.precoCheio}`);
  const p3 = await pedir({ campanha: campanha.slug, campanhaDesconto: 10 }, [
    { size: "Único 36/42", quantity: 1 },
    { size: "Plus 44/48", quantity: 1 },
  ]);
  conferir(p3.unit("Único 36/42") === 71.91 && p3.unit("Plus 44/48") === 80.91, `pedido: 71,91 e 80,91 (vieram ${p3.unit("Único 36/42")} e ${p3.unit("Plus 44/48")})`);

  console.log("4) CATÁLOGO de campanha (20%): idem");
  const htmlPromo = await (await fetch(`${app}/catalogo/${company.slug}/c/${promo.slug}`)).text();
  conferir(htmlPromo.includes("71.92"), "a página da campanha traz o Plus a 71,92 (89,90 − 20%)");
  const p4 = await pedir({ promo: promo.slug }, [
    { size: "Único 36/42", quantity: 1 },
    { size: "Plus 44/48", quantity: 1 },
  ]);
  conferir(p4.unit("Único 36/42") === 63.92 && p4.unit("Plus 44/48") === 71.92, `pedido: 63,92 e 71,92 (vieram ${p4.unit("Único 36/42")} e ${p4.unit("Plus 44/48")})`);

  console.log("5) link de ATACADO: vale o atacado de cada tamanho");
  const atacado = await acervoDaVitrine(company, { modo: "ATACADO" });
  conferir(atacado.find((p) => p.id === top.id)?.precoCatalogo === 50, "o modelo a R$ 50,00");
  conferir(tam(atacado, top.id, "Plus 44/48")?.preco === 60, "o Plus a R$ 60,00");
  const p5 = await pedir({ link: link.code }, [
    { size: "Único 36/42", quantity: 1 },
    { size: "Plus 44/48", quantity: 1 },
  ]);
  conferir(p5.unit("Único 36/42") === 50 && p5.unit("Plus 44/48") === 60, `pedido: 50 e 60 (vieram ${p5.unit("Único 36/42")} e ${p5.unit("Plus 44/48")})`);
  conferir(p5.pedido?.priceMode === "ATACADO", "o pedido guarda a tabela de atacado");

  console.log("6) o navegador não manda no preço: número inventado no corpo é ignorado");
  const p6 = await pedir({}, [{ size: "Plus 44/48", quantity: 1, unitPrice: 1, price: 1 } as never]);
  conferir(p6.unit("Plus 44/48") === 89.9, `o Plus saiu a 89,90 mesmo com preço 1 no corpo (veio ${p6.unit("Plus 44/48")})`);

  console.log("7) preço próprio ZERADO na variação não deixa o tamanho de graça");
  await db.productVariant.updateMany({ where: { productId: top.id, size: "Plus 44/48" }, data: { retailPrice: 0 } });
  const p7 = await pedir({}, [{ size: "Plus 44/48", quantity: 1 }]);
  conferir(p7.unit("Plus 44/48") === 79.9, `zero cai no preço do modelo, 79,90 (veio ${p7.unit("Plus 44/48")})`);

  console.log("8) o total da mensagem não bate com o gravado: o pedido entra e a loja é avisada");
  await db.productVariant.updateMany({ where: { productId: top.id, size: "Plus 44/48" }, data: { retailPrice: 89.9 } });
  const p8 = await pedir(
    { message: `*Novo pedido — ${company.name}*\n\n*Tops*\n• Top Kesia Preto — Plus 44/48 ×2  (2 peças · R$ 159,80)\n\n*Total:* 2 peças · R$ 159,80\n` },
    [{ size: "Plus 44/48", quantity: 2 }]
  );
  conferir(p8.status === 201 && p8.pedido?.subtotal === 179.8, `entrou pelo preço do servidor, 179,80 (veio ${p8.status} / ${p8.pedido?.subtotal})`);
  conferir((p8.pedido?.notes ?? "").includes("R$ 159,80") && (p8.pedido?.notes ?? "").includes("R$ 179,80"), "a observação do pedido diz os dois valores");
  conferir(
    (await db.orderEvent.count({ where: { orderId: p8.pedido?.id ?? "", description: { contains: "O total que a cliente viu" } } })) === 1,
    "o histórico do pedido tem a nota"
  );
  const p8b = await pedir(
    { message: `*Novo pedido — ${company.name}*\n\n*Total:* 2 peças · R$ 179,80\n` },
    [{ size: "Plus 44/48", quantity: 2 }]
  );
  conferir(!(p8b.pedido?.notes ?? "").includes("O total que a cliente viu"), "total que bate não ganha aviso");
  conferir(!(p2.pedido?.notes ?? "").includes("O total que a cliente viu"), "mensagem sem total não ganha aviso");

  console.log("9) a ficha devolve ao preço do modelo o tamanho que a pessoa esvaziou — e não toca nos outros");
  const senha = "senha-de-teste-123";
  const admin = await db.user.create({
    data: { companyId: company.id, name: "Dona", email: `dona-${marca}@teste.local`, passwordHash: await bcrypt.hash(senha, 4), role: "ADMIN" },
  });
  const entrar = await fetch(`${app}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: admin.email, password: senha }),
    redirect: "manual",
  });
  const cookie = entrar.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const ligada = await db.productVariant.create({
    data: { productId: top.id, color: "Preto", size: "GG", stock: 1, retailPrice: 95, nuvemshopId: `ns-${marca}` },
  });
  const r9 = await fetch(`${app}/api/products/${top.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      variantStocks: (await db.productVariant.findMany({ where: { productId: top.id, size: "Plus 44/48" } })).map((v) => ({
        id: v.id,
        retailPrice: null,
        wholesalePrice: null,
      })),
    }),
  });
  conferir(r9.ok, `a ficha aceitou (veio ${r9.status} ${r9.ok ? "" : await r9.text()})`);
  const depois = await db.productVariant.findMany({ where: { productId: top.id } });
  const plus = depois.find((v) => v.size === "Plus 44/48");
  conferir(plus?.retailPrice === null && plus?.wholesalePrice === null, "o Plus voltou ao preço do modelo");
  conferir(depois.find((v) => v.id === ligada.id)?.retailPrice === 95, "o tamanho que não foi mexido ficou com o preço dele");
  const modelo = await db.product.findUnique({ where: { id: top.id } });
  conferir(modelo?.retailPrice === 79.9 && modelo?.wholesalePrice === 50 && modelo?.name === "Top Kesia", "o modelo não foi tocado");
  conferir(
    (await db.commEvent.count({ where: { companyId: company.id, type: "produtos.preco-de-tamanho" } })) === 1,
    "ficou registrado na Central de Comunicação"
  );
  const p9 = await pedir({}, [{ size: "Plus 44/48", quantity: 1 }]);
  conferir(p9.unit("Plus 44/48") === 79.9, `o catálogo passa a cobrar 79,90 pelo Plus (veio ${p9.unit("Plus 44/48")})`);

  // MANTER=1 deixa a loja de pé para olhar a vitrine no navegador
  if (process.env.MANTER) {
    await db.productVariant.updateMany({ where: { productId: top.id, size: "Plus 44/48" }, data: { retailPrice: 89.9 } });
    console.log(`\nloja mantida: ${app}/catalogo/${company.slug}`);
    return;
  }
  await db.company.delete({ where: { id: company.id } });
  await db.loginThrottle.deleteMany({ where: { key: { contains: company.id } } });
  console.log(process.exitCode ? "\nFALHOU" : "\nTudo certo");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
