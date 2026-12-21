/**
 * PROVA DE PONTA A PONTA — "Criar em outras cores" (RN-121), contra o
 * Postgres local, pelo motor de verdade (`criarEmOutrasCores`).
 *
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" npx tsx scripts/e2e-outras-cores.ts
 *
 * Confere: um produto por cor com o que é do modelo copiado (preços, preço
 * por tamanho, categoria, NCM…), estoque zero, sem foto, sem vínculo, código
 * de barras NOVO; código/SKU repetido recusado sem criar NADA; a chavinha
 * sob encomenda só copiada pela gerência; loja vizinha intocada.
 * Cria as próprias lojas e as apaga no fim.
 */
import { db } from "@/lib/db";
import { criarEmOutrasCores } from "@/lib/outras-cores";

const conferir = (cond: boolean, t: string) => {
  console.log(`  ${cond ? "✅" : "❌"} ${t}`);
  if (!cond) process.exitCode = 1;
};

async function main() {
  const marca = Date.now();
  const loja = await db.company.create({ data: { name: `Cores ${marca}`, slug: `cores-${marca}`, whatsapp: "5511999990000" } });
  const vizinha = await db.company.create({ data: { name: `Vizinha ${marca}`, slug: `viz-${marca}`, whatsapp: "5511999990001" } });
  try {
    const origem = await db.product.create({
      data: {
        companyId: loja.id,
        name: "Decote Quadrada Com Manga",
        sku: "DQM - MARINHO",
        category: "Blusas",
        costPrice: 15,
        wholesalePrice: 34,
        retailPrice: 59.9,
        minQuantity: 6,
        weightGrams: 180,
        ncm: "61061000",
        composition: "96% viscose 4% elastano",
        minStock: 5,
        sobEncomenda: true,
        nuvemshopId: "ns-1",
        tags: "novidade",
        images: { create: [{ url: "data:image/png;base64,AAAA", order: 0 }] },
        variants: {
          create: [
            { color: "Marinho", size: "G", sku: "DQM-MAR-G", stock: 10 },
            { color: "Marinho", size: "P", sku: "DQM-MAR-P", stock: 20, nuvemshopId: "nsv-1" },
            { color: "Marinho", size: "Plus", sku: "DQM-MAR-PLUS", stock: 10, retailPrice: 69.9, wholesalePrice: 39 },
          ],
        },
      },
    });
    // a vizinha tem o MESMO código que vamos criar: não pode atrapalhar
    await db.product.create({
      data: { companyId: vizinha.id, name: "X", sku: "DQM - PRETO", category: "Blusas", variants: { create: [{ color: "Preto", size: "P", sku: "DQM-PRE-P" }] } },
    });
    const dona = { id: "u-dona", name: "Dona", companyId: loja.id, gerencia: true };
    const vendedora = { id: "u-vend", name: "Vend", companyId: loja.id, gerencia: false };

    console.log("\n1. cria duas cores de uma vez");
    const r = await criarEmOutrasCores(dona, origem.id, [{ cor: "Preto" }, { cor: "Vinho" }], { ativo: true });
    conferir(r.ok && r.criados.length === 2, "dois modelos criados");
    const novos = await db.product.findMany({
      where: { companyId: loja.id, id: { not: origem.id } },
      include: { variants: true, images: true },
      orderBy: { sku: "asc" },
    });
    const preto = novos.find((p) => p.sku === "DQM - PRETO");
    conferir(!!preto && novos.some((p) => p.sku === "DQM - VINHO"), "códigos DQM - PRETO e DQM - VINHO");
    if (preto) {
      conferir(preto.name === origem.name && preto.category === "Blusas", "nome e categoria iguais");
      conferir(preto.wholesalePrice === 34 && preto.retailPrice === 59.9 && preto.costPrice === 15, "preços e custo copiados");
      conferir(preto.ncm === "61061000" && preto.composition === origem.composition && preto.weightGrams === 180 && preto.minStock === 5 && preto.minQuantity === 6 && preto.tags === "novidade", "NCM, composição, peso, mínimos e etiquetas copiados");
      conferir(preto.nuvemshopId === null && preto.jueriId === null, "sem vínculo com Nuvemshop/Jueri");
      conferir(preto.images.length === 0, "sem foto");
      conferir(preto.sobEncomenda === true, "gerência: a chavinha sob encomenda acompanha");
      conferir(preto.variants.length === 3 && preto.variants.every((v) => v.color === "Preto" && v.stock === 0 && v.nuvemshopId === null), "três tamanhos, cor Preto, estoque zero, sem vínculo");
      conferir(preto.variants.map((v) => v.sku).sort().join() === "DQM-PRE-G,DQM-PRE-P,DQM-PRE-PLUS", "SKU de cada tamanho com a sigla nova");
      const plus = preto.variants.find((v) => v.size === "Plus");
      const p = preto.variants.find((v) => v.size === "P");
      conferir(plus?.retailPrice === 69.9 && plus?.wholesalePrice === 39 && p?.retailPrice === null, "o Plus mantém o preço próprio (RN-118); o P segue o modelo");
      const antigos = new Set((await db.productVariant.findMany({ where: { productId: origem.id }, select: { barcode: true } })).map((v) => v.barcode));
      conferir(preto.variants.every((v) => !!v.barcode && !antigos.has(v.barcode)), "código de barras NOVO em cada tamanho");
    }
    const mov = await db.inventoryMovement.count({ where: { companyId: loja.id, variant: { productId: { not: origem.id } } } });
    conferir(mov === 0, "nenhum movimento de estoque criado");
    const ev = await db.commEvent.findFirst({ where: { companyId: loja.id, type: "produtos.outras-cores" } });
    conferir(!!ev && (ev.payload ?? "").includes("DQM - VINHO") && (ev.payload ?? "").includes("Dona"), "registrado na Central de Comunicação, com quem fez");

    console.log("\n2. repetido é recusado sem criar nada");
    const antes = await db.product.count({ where: { companyId: loja.id } });
    const r2 = await criarEmOutrasCores(dona, origem.id, [{ cor: "Rosa" }, { cor: "Preto" }], { ativo: true });
    conferir(!r2.ok && r2.status === 409 && !!r2.recusas?.some((x) => x.cor === "Preto" && x.campo === "codigo"), "código que já existe: 409 dizendo a cor e o campo");
    const r3 = await criarEmOutrasCores(dona, origem.id, [{ cor: "Rosa", sigla: "VIN" }], { ativo: true });
    conferir(!r3.ok && !!r3.recusas?.some((x) => x.campo === "sigla"), "SKU que já existe: recusado");
    const r4 = await criarEmOutrasCores(dona, origem.id, [{ cor: "marinho" }], { ativo: true });
    conferir(!r4.ok && !!r4.recusas?.some((x) => x.campo === "cor"), "a cor que o modelo já é: recusada");
    conferir((await db.product.count({ where: { companyId: loja.id } })) === antes, "nada foi criado nas recusas");

    console.log("\n3. vendedora, inativo e recorte por loja");
    const r5 = await criarEmOutrasCores(vendedora, origem.id, [{ cor: "Rosa" }], { ativo: false });
    const rosa = await db.product.findFirst({ where: { companyId: loja.id, sku: "DQM - ROSA" } });
    conferir(r5.ok && r5.encomendaNaoCopiada && rosa?.sobEncomenda === null, "vendedora não liga a chavinha sob encomenda na cópia");
    conferir(rosa?.active === false, "desmarcado: o modelo nasce inativo");
    const r6 = await criarEmOutrasCores({ ...dona, companyId: vizinha.id }, origem.id, [{ cor: "Verde" }], { ativo: true });
    conferir(!r6.ok && r6.status === 404, "outra loja não copia este modelo (404)");
    conferir((await db.product.count({ where: { companyId: vizinha.id } })) === 1, "a loja vizinha segue com 1 produto");
    const o = await db.product.findUnique({ where: { id: origem.id }, include: { variants: true, images: true } });
    conferir(o?.sku === "DQM - MARINHO" && o.variants.length === 3 && o.images.length === 1 && o.variants.reduce((s, v) => s + v.stock, 0) === 40, "o modelo original não mudou");
  } finally {
    await db.company.deleteMany({ where: { id: { in: [loja.id, vizinha.id] } } });
    await db.$disconnect();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
