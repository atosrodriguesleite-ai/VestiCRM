/**
 * PROVA A RN-118 contra o Postgres local — o caso do "Top Kesia" da Entre
 * Linhas (16/12/2026): na Nuvemshop, "Único 36/42" a R$ 79,90 e "Plus 44/48" a
 * R$ 89,90. Roda o `upsertProduct`, o `pushPriceToNuvemshop` e o
 * `aplicarReajuste` de verdade, com uma Nuvemshop de mentira (o `fetch`), e
 * confere:
 *  1. a sincronização põe cada tamanho com o preço dele, em qualquer ordem em
 *     que a Nuvemshop devolva as variações — e o modelo que já estava num
 *     dos dois preços NÃO troca de lado;
 *  2. a rodada seguinte não grava nada (o preço não troca mais a cada sync);
 *  3. mudar o varejo do modelo aqui manda a CADA variação o preço dela — o
 *     Plus não é achatado;
 *  4. com preço a caminho (RN-057), a sincronização não passa por cima;
 *  5. o reajuste em lote de +10% sobe os dois e manda os dois; o de valor
 *     fixo deixa a peça de fora;
 *  6. a loja igualou os tamanhos lá: o preço próprio some;
 *  7. produto que só existe lá nasce com o preço próprio no tamanho certo;
 *  8. vínculo órfão (variação apagada lá) não vota com o preço velho;
 *  9. "Separar em produto próprio" leva o preço da cor para o modelo novo.
 *
 *   DATABASE_URL=... AUTH_SECRET=... npx tsx --tsconfig tsconfig.json scripts/e2e-preco-por-tamanho.ts
 */
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { pushPriceToNuvemshop, upsertProduct } from "@/lib/nuvemshop";
import { marcarPrecoPendente } from "@/lib/nuvemshop-preco-pendente";
import { aplicarReajuste, preverReajuste } from "@/lib/reajuste-preco";
import { separarEmProdutoProprio } from "@/lib/estoque/separar-variacoes";
import type { SessionUser } from "@/lib/auth";

const check = (n: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? "✅" : "❌", n, ok || extra === undefined ? "" : JSON.stringify(extra));
  if (!ok) process.exitCode = 1;
};

// a Nuvemshop de mentira: guarda cada PUT de preço que recebeu
const puts: { path: string; price: string }[] = [];
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (init?.method === "PUT") {
    puts.push({ path: u.replace(/^.*?\/products\//, ""), price: JSON.parse(String(init.body)).price });
    return new Response("{}", { status: 200 });
  }
  return new Response("{}", { status: 200 });
}) as typeof fetch;

const CORES = ["Preto", "Verde"] as const;
const TAMANHOS = ["Único 36/42", "Plus 44/48"] as const;
const produtoDeLa = (id: string, precos: Record<string, string>, invertido = false) => {
  const variants = CORES.flatMap((c) =>
    TAMANHOS.map((t) => ({
      id: `${id}-${c}-${t.startsWith("Plus") ? "plus" : "unico"}`.toLowerCase(),
      sku: `${id}-${c}-${t}`.toUpperCase(),
      price: precos[t],
      stock: 5,
      values: [{ pt: c }, { pt: t }],
    }))
  );
  return {
    id,
    name: { pt: "Top Kesia" },
    attributes: [{ pt: "Cor" }, { pt: "Tamanho" }],
    variants: invertido ? variants.reverse() : variants,
  };
};
const DOIS = { "Único 36/42": "79.90", "Plus 44/48": "89.90" };

async function main() {
  const tag = `ppt-${Date.now()}`;
  const co = await db.company.create({ data: { name: tag, slug: tag } });
  await db.nuvemshopConnection.create({
    data: { companyId: co.id, storeId: tag, accessToken: encryptSecret("token-de-teste") },
  });
  const criar = (nsId: string, retail: number) =>
    db.product.create({
      data: {
        companyId: co.id,
        name: `Top Kesia ${nsId}`,
        sku: `${nsId}-${tag}`,
        category: "Tops",
        wholesalePrice: 40,
        retailPrice: retail,
        variants: {
          create: CORES.flatMap((c) =>
            TAMANHOS.map((t) => ({ color: c, size: t, stock: 0, sku: `${nsId}-${c}-${t}`.toUpperCase() }))
          ),
        },
      },
    });
  const ler = async (productId: string) => {
    const p = await db.product.findUniqueOrThrow({ where: { id: productId }, include: { variants: true } });
    return {
      modelo: p.retailPrice,
      atacado: p.wholesalePrice,
      tamanhos: Object.fromEntries(p.variants.map((v) => [`${v.color} ${v.size}`, v.retailPrice])),
      // a "versão" das linhas no Postgres: muda a cada gravação, mesmo a que
      // grava o mesmo número — é a prova de que a rodada não escreveu nada
      versao: (
        await db.$queryRaw<{ x: string }[]>`
          SELECT string_agg(x, ',' ORDER BY x) AS x FROM (
            SELECT 'p' || xmin::text AS x FROM "Product" WHERE id = ${productId}
            UNION ALL SELECT 'v' || id || xmin::text FROM "ProductVariant" WHERE "productId" = ${productId}
          ) t`
      )[0].x,
    };
  };
  const certo = (e: Awaited<ReturnType<typeof ler>>, modelo: number, plus: number | null, unico: number | null = null) =>
    e.modelo === modelo &&
    CORES.every((c) => e.tamanhos[`${c} Único 36/42`] === unico && e.tamanhos[`${c} Plus 44/48`] === plus);

  // 1. as duas ordens da API, partindo de um modelo com o preço "errado"
  const a = await criar("npa", 50);
  const b = await criar("npb", 89.9);
  await upsertProduct(co.id, produtoDeLa("npa", DOIS));
  await upsertProduct(co.id, produtoDeLa("npb", DOIS, true));
  const ea = await ler(a.id);
  const eb = await ler(b.id);
  check("1. modelo sem preço de nenhum tamanho: vira 79,90 e o Plus ganha preço próprio 89,90", certo(ea, 79.9, 89.9), ea);
  check("1. modelo que já estava em 89,90 (ordem inversa da API): FICA, e o Único ganha preço próprio 79,90", certo(eb, 89.9, null, 79.9), eb);
  check("1. o atacado não foi tocado", ea.atacado === 40);

  // 2. a rodada seguinte não grava nada
  await upsertProduct(co.id, produtoDeLa("npa", DOIS, true));
  const ea2 = await ler(a.id);
  check("2. rodada seguinte: nada muda, e NENHUMA linha foi regravada", certo(ea2, 79.9, 89.9) && ea2.versao === ea.versao);

  // 3. varejo do modelo muda aqui → cada variação vai com o preço dela
  await db.product.update({ where: { id: a.id }, data: { retailPrice: 82.9 } });
  await marcarPrecoPendente(co.id, [a.id]);
  puts.length = 0;
  await pushPriceToNuvemshop(co.id, [a.id]);
  const unicos = puts.filter((p) => p.path.includes("unico"));
  const plus = puts.filter((p) => p.path.includes("plus"));
  check("3. foram 4 envios, um por variação vinculada", puts.length === 4, puts);
  check("3. os Único foram a 82,90", unicos.length === 2 && unicos.every((p) => p.price === "82.90"), unicos);
  check("3. os Plus foram a 89,90 — NÃO achatados", plus.length === 2 && plus.every((p) => p.price === "89.90"), plus);
  check("3. confirmado: saiu da fila", (await db.nuvemshopPrecoPendente.count({ where: { productId: a.id } })) === 0);

  // 4. com preço a caminho, a sync não passa por cima
  await db.product.update({ where: { id: a.id }, data: { retailPrice: 84.9 } });
  await marcarPrecoPendente(co.id, [a.id]);
  await upsertProduct(co.id, produtoDeLa("npa", { "Único 36/42": "82.90", "Plus 44/48": "89.90" }));
  const ea4 = await ler(a.id);
  check("4. preço a caminho: a sincronização NÃO devolve o número velho de lá", certo(ea4, 84.9, 89.9), ea4);
  await pushPriceToNuvemshop(co.id, [a.id]);

  // 5. reajuste em lote
  const previa = await preverReajuste(co.id, { categoria: "Tops", campos: ["varejo"], modo: "fixo", valor: 99.9 });
  check("5. valor fixo: as peças com preço por tamanho ficam de fora, ditas", previa.resumo.porTamanho === 2 && previa.resumo.alterados === 0, previa.resumo);
  puts.length = 0;
  await aplicarReajuste(co.id, { categoria: "Tops", campos: ["varejo"], modo: "percentual", valor: 10 }, { id: "u", name: "Teste" });
  const ea5 = await ler(a.id);
  check("5. +10%: modelo 84,90 → 93,39 e Plus 89,90 → 98,89", certo(ea5, 93.39, 98.89), ea5);
  const eb5a = await ler(b.id);
  check("5. +10% na peça B: modelo 89,90 → 98,89 e Único 79,90 → 87,89", certo(eb5a, 98.89, null, 87.89), eb5a);
  // fora de uma requisição o espelho roda solto: espera ele terminar
  for (let i = 0; i < 50 && (await db.nuvemshopPrecoPendente.count({ where: { companyId: co.id } })) > 0; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  check("5. o envio foi confirmado: a fila esvaziou", (await db.nuvemshopPrecoPendente.count({ where: { companyId: co.id } })) === 0);
  const plus5 = puts.filter((p) => p.path.includes("plus"));
  const unico5 = puts.filter((p) => p.path.startsWith("npa") && p.path.includes("unico"));
  check("5. os Plus foram para a Nuvemshop a 98,89", plus5.length >= 4 && plus5.every((p) => p.price === "98.89"), puts);
  check("5. os Único da peça A foram a 93,39", unico5.length >= 2 && unico5.every((p) => p.price === "93.39"), unico5);

  // 6. a loja igualou os tamanhos lá
  const eb5 = await ler(b.id);
  await upsertProduct(co.id, produtoDeLa("npb", { "Único 36/42": "95.00", "Plus 44/48": "95.00" }));
  const eb6 = await ler(b.id);
  check("6. igualou lá: modelo 95 e o preço próprio some", certo(eb6, 95, null), { antes: eb5, depois: eb6 });

  // 8. vínculo órfão: variação apagada lá, ainda carimbada aqui, não vota
  //    com o preço velho (2 vivas a 120 contra 3 órfãs a 95 → o modelo vai a 120)
  const orfas = await Promise.all(
    ["o1", "o2", "o3"].map((t) =>
      db.productVariant.create({
        data: { productId: b.id, color: "Sumiu", size: t, stock: 0, nuvemshopId: `npb-orfa-${t}`, nuvemshopProductId: "npb" },
      })
    )
  );
  const soPreto = produtoDeLa("npb", { "Único 36/42": "120.00", "Plus 44/48": "120.00" });
  soPreto.variants = soPreto.variants.filter((v) => v.id.includes("preto"));
  await db.productVariant.updateMany({
    where: { productId: b.id, color: "Verde" },
    data: { nuvemshopId: null, nuvemshopProductId: null },
  });
  await upsertProduct(co.id, soPreto);
  const eb8 = await db.product.findUniqueOrThrow({ where: { id: b.id }, include: { variants: true } });
  check(
    "8. vínculo órfão não vota: o modelo foi a 120 e a órfã ficou como estava",
    eb8.retailPrice === 120 && eb8.variants.filter((v) => orfas.some((o) => o.id === v.id)).every((v) => v.retailPrice === null),
    { modelo: eb8.retailPrice, v: eb8.variants.map((v) => [v.color, v.size, v.retailPrice]) }
  );

  // 7. produto que só existe lá
  await upsertProduct(co.id, produtoDeLa("npc", DOIS));
  const novo = await db.product.findFirstOrThrow({ where: { companyId: co.id, nuvemshopId: "npc" } });
  const ec = await ler(novo.id);
  check("7. produto novo espelhado: modelo 79,90 e Plus 89,90", certo(ec, 79.9, 89.9), ec);

  // 9. "Separar em produto próprio": a cor que custa diferente vira produto
  //    com o preço DELA no modelo (não o da peça de origem com preço próprio
  //    em todos os tamanhos, que a sincronização nunca corrigiria)
  const regata = await db.product.create({
    data: {
      companyId: co.id,
      nuvemshopId: "npx",
      name: "Regata",
      sku: `REG-${tag}`,
      category: "Regatas",
      wholesalePrice: 20,
      retailPrice: 30,
      variants: {
        create: [
          ...["P", "M"].map((t) => ({ color: "Azul", size: t, stock: 1, sku: `REG-AZ-${t}-${tag}`, nuvemshopId: `npx-${t}`, nuvemshopProductId: "npx" })),
          ...["P", "M"].map((t) => ({ color: "Laranja", size: t, stock: 1, sku: `REG-LA-${t}-${tag}`, nuvemshopId: `npy-${t}`, nuvemshopProductId: "npy", retailPrice: 35 })),
        ],
      },
    },
  });
  const sep = await separarEmProdutoProprio(
    { id: "u", name: "Teste", companyId: co.id, role: "ADMIN" } as unknown as SessionUser,
    regata.id,
    "npy"
  );
  const laranja = sep.ok ? await ler(sep.produtoId) : null;
  check(
    "9. cor separada: o produto novo nasce com modelo 35 e sem preço próprio sobrando",
    !!laranja && laranja.modelo === 35 && Object.values(laranja.tamanhos).every((x) => x === null),
    { sep, laranja }
  );
  const azul = await ler(regata.id);
  check("9. a peça de origem segue a 30", azul.modelo === 30 && Object.values(azul.tamanhos).every((x) => x === null), azul);

  await db.company.delete({ where: { id: co.id } });
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
