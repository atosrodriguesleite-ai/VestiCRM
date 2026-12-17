/**
 * PROVA DE PONTA A PONTA — a FICHA grava o preço por tamanho (RN-118, etapa
 * 3), contra o Postgres local e pela rota de verdade da ficha.
 *
 *   npx next dev -p 3999
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" APP_URL=http://127.0.0.1:3999 \
 *     npx tsx scripts/e2e-ficha-preco-por-tamanho.ts
 *
 * Confere: o Plus ganha preço próprio (varejo e atacado) e a busca de
 * produtos o devolve às telas de pedido; igual ao da peça não vira preço
 * próprio; zero é recusado; peça do Jueri é recusada; o varejo do tamanho
 * ligado à Nuvemshop entra na fila de envio; a cor nova herda o preço do
 * tamanho; esvaziar volta ao preço da peça; e fica registrado.
 * Cria a própria loja e a apaga no fim.
 */
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { precoSugeridoDoTamanho } from "@/lib/orders";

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
    data: { name: `Ficha Teste ${marca}`, slug: `ficha-${marca}`, whatsapp: "5511999990000" },
  });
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
  const salvar = (id: string, body: unknown) =>
    fetch(`${app}/api/products/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  const top = await db.product.create({
    data: {
      companyId: company.id,
      name: "Top Kesia",
      sku: `TOP-${marca}`,
      category: "Tops",
      retailPrice: 79.9,
      wholesalePrice: 50,
      variants: {
        create: [
          { color: "Preto", size: "Único 36/42", stock: 5 },
          { color: "Preto", size: "Plus 44/48", stock: 5 },
          { color: "Branco", size: "Plus 44/48", stock: 5 },
        ],
      },
    },
    include: { variants: true },
  });
  const unico = top.variants.find((v) => v.size === "Único 36/42")!;
  const plus = top.variants.filter((v) => v.size === "Plus 44/48");
  const ler = (id: string) => db.productVariant.findUniqueOrThrow({ where: { id } });

  console.log("1) a ficha dá preço próprio ao Plus (varejo e atacado), em todas as cores");
  const r1 = await salvar(top.id, {
    variantStocks: plus.map((v) => ({ id: v.id, retailPrice: 89.9, wholesalePrice: 60 })),
  });
  conferir(r1.ok, `a ficha aceitou (veio ${r1.status} ${r1.ok ? "" : await r1.text()})`);
  for (const v of plus) {
    const d = await ler(v.id);
    conferir(d.retailPrice === 89.9 && d.wholesalePrice === 60, `${d.color} Plus ficou 89,90 / 60`);
  }
  conferir((await ler(unico.id)).retailPrice === null, "o Único não foi tocado");
  conferir(
    (await db.commEvent.count({ where: { companyId: company.id, type: "produtos.preco-de-tamanho" } })) === 1,
    "ficou registrado na Central de Comunicação"
  );
  conferir(
    (await db.nuvemshopPrecoPendente.count({ where: { productId: top.id } })) === 0,
    "peça que não é da Nuvemshop não entra em fila nenhuma"
  );

  console.log("2) a busca de produtos entrega o preço do tamanho às telas de pedido");
  const busca = (await (await fetch(`${app}/api/products?id=${top.id}`, { headers: { cookie } })).json()) as {
    retailPrice: number;
    wholesalePrice: number;
    variants: { id: string; size: string; retailPrice: number | null; wholesalePrice: number | null }[];
  }[];
  const daBusca = busca[0];
  const vPlus = daBusca?.variants.find((v) => v.id === plus[0].id);
  const vUnico = daBusca?.variants.find((v) => v.id === unico.id);
  conferir(vPlus?.retailPrice === 89.9 && vPlus?.wholesalePrice === 60, "a variação Plus chega com 89,90 / 60");
  conferir(precoSugeridoDoTamanho(daBusca, vPlus) === 60, "Novo pedido sugere R$ 60 (atacado do Plus)");
  conferir(precoSugeridoDoTamanho(daBusca, vUnico) === 50, "e R$ 50 pelo Único (atacado da peça)");
  conferir(
    precoSugeridoDoTamanho(daBusca, vPlus, { source: "CATALOGO", catalogPriceMode: "VAREJO" }) === 89.9,
    "num pedido que veio do catálogo em varejo, o Plus acrescentado sugere R$ 89,90"
  );

  console.log("3) igual ao preço da peça não é preço próprio; zero e negativo são recusados");
  const r3 = await salvar(top.id, { variantStocks: [{ id: unico.id, retailPrice: 79.9, wholesalePrice: 50 }] });
  conferir(r3.ok, "salvar o Único com o preço da peça passa");
  const u3 = await ler(unico.id);
  conferir(u3.retailPrice === null && u3.wholesalePrice === null, "e nada é gravado como preço próprio");
  const r3b = await salvar(top.id, { variantStocks: [{ id: unico.id, retailPrice: 0 }] });
  conferir(r3b.status === 400, `zero é recusado (veio ${r3b.status})`);
  const r3c = await salvar(top.id, { variantStocks: [{ id: unico.id, wholesalePrice: -5 }] });
  conferir(r3c.status === 400, `negativo é recusado (veio ${r3c.status})`);

  console.log("4) mudar o preço da PEÇA no mesmo salvamento: a comparação é com o preço novo");
  const r4 = await salvar(top.id, { retailPrice: 89.9, variantStocks: plus.map((v) => ({ id: v.id, retailPrice: 89.9 })) });
  conferir(r4.ok, "a ficha aceitou");
  conferir((await ler(plus[0].id)).retailPrice === null, "o Plus igual ao novo preço da peça deixou de ser preço próprio");
  await salvar(top.id, { retailPrice: 79.9, variantStocks: plus.map((v) => ({ id: v.id, retailPrice: 89.9 })) });
  conferir((await ler(plus[0].id)).retailPrice === 89.9, "voltando a peça a 79,90, o Plus a 89,90 é preço próprio de novo");

  console.log("5) a cor nova herda o preço do TAMANHO dela");
  const r5 = await salvar(top.id, {
    addVariants: [
      { color: "Rosa", size: "Plus 44/48", stock: 1 },
      { color: "Rosa", size: "Único 36/42", stock: 1 },
    ],
  });
  conferir(r5.ok, `a ficha aceitou (veio ${r5.status})`);
  const rosas = await db.productVariant.findMany({ where: { productId: top.id, color: "Rosa" } });
  const rosaPlus = rosas.find((v) => v.size === "Plus 44/48");
  const rosaUnico = rosas.find((v) => v.size === "Único 36/42");
  conferir(rosaPlus?.retailPrice === 89.9 && rosaPlus?.wholesalePrice === 60, "Rosa Plus nasceu a 89,90 / 60");
  conferir(rosaUnico?.retailPrice === null && rosaUnico?.wholesalePrice === null, "Rosa Único nasceu seguindo a peça");

  console.log("6) tamanho ligado à Nuvemshop: o varejo digitado entra na fila de envio");
  const ns = await db.product.create({
    data: {
      companyId: company.id,
      name: "Legging NS",
      sku: `LEG-${marca}`,
      category: "Leggings",
      retailPrice: 100,
      wholesalePrice: 70,
      nuvemshopId: `nsp-${marca}`,
      variants: {
        create: [
          { color: "Preto", size: "P", stock: 3, nuvemshopId: `nsv1-${marca}`, nuvemshopProductId: `nsp-${marca}` },
          { color: "Preto", size: "GG", stock: 3, nuvemshopId: `nsv2-${marca}`, nuvemshopProductId: `nsp-${marca}` },
        ],
      },
    },
    include: { variants: true },
  });
  const gg = ns.variants.find((v) => v.size === "GG")!;
  const r6a = await salvar(ns.id, { variantStocks: [{ id: gg.id, wholesalePrice: 80 }] });
  conferir(r6a.ok, "o atacado do GG é daqui e salva");
  conferir(
    (await db.nuvemshopPrecoPendente.count({ where: { productId: ns.id } })) === 0,
    "atacado não vai para a Nuvemshop: nenhuma fila"
  );
  const r6 = await salvar(ns.id, { variantStocks: [{ id: gg.id, retailPrice: 115 }] });
  conferir(r6.ok, `o varejo do GG salvou (veio ${r6.status} ${r6.ok ? "" : await r6.text()})`);
  conferir((await ler(gg.id)).retailPrice === 115, "GG ficou a 115 aqui");
  conferir(
    (await db.nuvemshopPrecoPendente.count({ where: { productId: ns.id } })) === 1,
    "e o produto entrou na fila de envio de preço (RN-057)"
  );
  const registros = () => db.commEvent.count({ where: { companyId: company.id, type: "produtos.preco-de-tamanho" } });
  const antes6 = await registros();
  const r6b = await salvar(ns.id, { variantStocks: [{ id: gg.id, retailPrice: 115 }] });
  conferir(r6b.ok, "salvar de novo o mesmo número passa em silêncio");
  conferir((await registros()) === antes6, "sem registro repetido");

  console.log("7) peça do Jueri: os preços são de lá — recusa");
  const jueri = await db.product.create({
    data: {
      companyId: company.id,
      name: "Anel Jueri",
      sku: `ANEL-${marca}`,
      category: "Anéis",
      retailPrice: 40,
      wholesalePrice: 20,
      jueriId: `j-${marca}`,
      variants: { create: [{ color: "Único", size: "16", stock: 2 }, { color: "Único", size: "18", stock: 2 }] },
    },
    include: { variants: true },
  });
  const r7 = await salvar(jueri.id, { variantStocks: [{ id: jueri.variants[0].id, retailPrice: 45 }] });
  conferir(r7.status === 400, `recusado (veio ${r7.status})`);
  conferir((await ler(jueri.variants[0].id)).retailPrice === null, "e nada foi gravado");

  console.log("8) vendedora de OUTRA loja não alcança a peça");
  const outra = await db.company.create({ data: { name: `Vizinha ${marca}`, slug: `vizinha-${marca}`, whatsapp: "5511999990001" } });
  const intrusa = await db.user.create({
    data: { companyId: outra.id, name: "Intrusa", email: `intrusa-${marca}@teste.local`, passwordHash: await bcrypt.hash(senha, 4), role: "ADMIN" },
  });
  const e2 = await fetch(`${app}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: intrusa.email, password: senha }),
    redirect: "manual",
  });
  const cookie2 = e2.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const r8 = await fetch(`${app}/api/products/${top.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: cookie2 },
    body: JSON.stringify({ variantStocks: [{ id: unico.id, retailPrice: 1 }] }),
  });
  conferir(r8.status === 404, `404 (veio ${r8.status})`);
  conferir((await ler(unico.id)).retailPrice === null, "o Único segue intacto");

  console.log("9) esvaziar o campo devolve o tamanho ao preço da peça");
  const todosPlus = await db.productVariant.findMany({ where: { productId: top.id, size: "Plus 44/48" } });
  const r9 = await salvar(top.id, { variantStocks: todosPlus.map((v) => ({ id: v.id, retailPrice: null, wholesalePrice: null })) });
  conferir(r9.ok, "a ficha aceitou");
  const depois = await db.productVariant.findMany({ where: { productId: top.id } });
  conferir(depois.every((v) => v.retailPrice === null && v.wholesalePrice === null), "nenhum tamanho tem mais preço próprio");
  const modelo = await db.product.findUniqueOrThrow({ where: { id: top.id } });
  conferir(modelo.retailPrice === 79.9 && modelo.wholesalePrice === 50, "o preço da peça não foi tocado");

  if (process.env.MANTER) {
    await db.productVariant.updateMany({ where: { productId: top.id, size: "Plus 44/48" }, data: { retailPrice: 89.9, wholesalePrice: 60 } });
    console.log(`\nloja mantida — entre com ${admin.email} / ${senha}`);
    return;
  }
  await db.company.delete({ where: { id: outra.id } });
  await db.company.delete({ where: { id: company.id } });
  await db.loginThrottle.deleteMany({ where: { key: { contains: `${marca}` } } });
  console.log(process.exitCode ? "\nFALHOU" : "\nTudo certo");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
