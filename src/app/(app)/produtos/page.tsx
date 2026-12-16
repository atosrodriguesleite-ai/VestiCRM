import { precoProprioValido } from "@/lib/preco-por-tamanho";
import { lerEnquadramento } from "@/lib/enquadramento";
import { ExternalLink, QrCode } from "lucide-react";
import { gruposParaSeparar, donoDoEstoque, donoDoPreco } from "@/lib/estoque/dono-do-estoque";
import { envioPendentePorVariacao } from "@/lib/nuvemshop-estoque-pendente";
import { estadoDoPrecoPorProduto } from "@/lib/nuvemshop-preco-pendente";
import { varrerEnviosDeEstoqueSeDevido } from "@/lib/nuvemshop";
import { after } from "next/server";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { imageHref } from "@/lib/img";
import { PageHeader } from "@/components/ui";
import { ProductsView, type ProductItem } from "./products-view";
import { catalogUrl } from "@/lib/catalog-url";
import { isManagerUp, isSupport, podeReajustarPreco } from "@/lib/scope";
import { parseCategoryOrder } from "@/lib/categories";
import { StockMonitor, type LowStockRow } from "./stock-monitor";
import { PhotoDoctor } from "./photo-doctor";
import { ExportCatalog } from "./export-catalog";
import { SkuManager } from "./sku-manager";
import { ReajustePreco } from "./reajuste-preco";
import { CategoryManager } from "./category-manager";
import { ordenarVariantes, ordenarTamanhos, compararTamanhos } from "@/lib/tamanhos";
import { vendeSobEncomenda } from "@/lib/sob-encomenda";
import { categoriasSobEncomenda } from "@/lib/sob-encomenda-data";

export const dynamic = "force-dynamic";

export default async function ProductsPage() {
  const user = await requireUser();

  // as quatro consultas desta tela são independentes: saem juntas, numa ida
  // só ao banco (a lista de produtos estava sozinha, esperando as outras)
  const [company, libraryColors, librarySizes, products] = await Promise.all([
    // só os campos que a tela usa: a ficha inteira arrastava o `logoUrl`
    // (a imagem em base64 no banco) a cada abertura da lista de produtos
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        slug: true,
        extraCategories: true,
        lowStockThreshold: true,
        catalogHideColors: true,
        catalogHideOutOfStock: true,
        mediaLibraryEnabled: true,
        etiquetasEnabled: true,
      },
    }),
    db.companyColor.findMany({
      where: { companyId: user.companyId },
      orderBy: { name: "asc" },
    }),
    db.companySize.findMany({
      where: { companyId: user.companyId },
      orderBy: { order: "asc" },
    }),
    db.product.findMany({
      where: { companyId: user.companyId },
      include: {
        variants: { orderBy: [{ color: "asc" }, { size: "asc" }] },
        images: { orderBy: { order: "asc" }, select: { id: true, color: true, enquadramento: true } },
      },
      orderBy: { name: "asc" },
    }),
  ]);
  // biblioteca sem ordem escolhida (todo mundo com order 0) cai na ordem de
  // ROUPA — senão o dropdown de tamanho saía "G, GG, M, P, PP"
  librarySizes.sort((a, b) => a.order - b.order || compararTamanhos(a.name, b.name));
  // grade na ORDEM DE ROUPA (PP, P, M, G, GG / 32, 34…): o banco só sabe
  // alfabeto — e no alfabeto o G vinha antes do M (pedido do dono, 12/08/2026)
  for (const p of products) {
    p.variants = ordenarVariantes(p.variants);
  }

  // RN-053: peças cuja baixa ainda não foi confirmada pela Nuvemshop — a
  // lojista precisa ver isso NA LINHA, senão a divergência só aparece quando
  // alguém roda a conferência da integração (e foi assim que a peça ficou
  // dias com 0 aqui e 41 lá)
  const envioPendente = await envioPendentePorVariacao(
    user.companyId,
    products.flatMap((p) => p.variants.filter((v) => v.nuvemshopId).map((v) => v.id))
  );

  // RN-057: varejo mudado aqui que a Nuvemshop ainda não confirmou
  const precoPendente = await estadoDoPrecoPorProduto(
    user.companyId,
    products.filter((p) => p.variants.some((v) => v.nuvemshopId)).map((p) => p.id)
  );
  // a fila de envio (estoque e preço, RN-053/RN-057) pega carona também
  // AQUI: é a tela onde a lojista olha o ⏳ — uma loja sem a Central aberta
  // e sem o módulo Estoque não tinha outra batida (achado da revisão)
  after(() => varrerEnviosDeEstoqueSeDevido(user.companyId));

  // as categorias que vendem SOB ENCOMENDA (RN-076): lidas UMA vez, antes da
  // lista (a ficha diz se a categoria está ligada) e do monitor de mínimo
  const catsSobEncomenda = await categoriasSobEncomenda(user.companyId);
  const items: ProductItem[] = products.map((p) => ({
    id: p.id,
    name: p.name,
    sku: p.sku,
    category: p.category,
    brand: p.brand,
    collection: p.collection,
    description: p.description,
    composition: p.composition,
    unidadeSingular: p.unidadeSingular,
    unidadePlural: p.unidadePlural,
    costPrice: p.costPrice,
    wholesalePrice: p.wholesalePrice,
    retailPrice: p.retailPrice,
    minQuantity: p.minQuantity,
    weightGrams: p.weightGrams,
    active: p.active,
    tags: p.tags,
    nuvemshopId: p.nuvemshopId,
    // RN-076: a chavinha da peça (nulo segue a categoria) e se a categoria está ligada
    sobEncomenda: p.sobEncomenda,
    categoriaSobEncomenda: catsSobEncomenda.has(p.category),
    // peça do Jueri não aceita a chavinha (a da Nuvemshop aceita: lá vai zero)
    vinculada: !!p.jueriId,
    temVariacaoNaNuvemshop: p.variants.some((v) => !!v.nuvemshopId),
    // RN-056: quem manda em cada preço (varejo da Nuvemshop, os dois do Jueri)
    // — a ficha tranca o campo, e o servidor é a segunda tranca
    precoDono: donoDoPreco({ nuvemshopId: p.nuvemshopId, jueriId: p.jueriId, variants: p.variants }),
    precoPendenteNuvemshop: precoPendente.get(p.id) ?? null,
    images: p.images.map((i) => ({
      id: i.id,
      url: imageHref(i.id),
      color: i.color,
      enquadramento: lerEnquadramento(i.enquadramento),
    })),
    // RN-050: cores que já são de OUTRO produto na Nuvemshop — a ficha
    // oferece separá-las em produto próprio (move, nunca apaga)
    separaveis: gruposParaSeparar(p, p.variants).map((g) => ({
      nsProdutoId: g.nsProdutoId,
      variantIds: g.variantes.map((v) => v.id),
      rotulo: g.variantes.map((v) => [v.color, v.size].filter(Boolean).join(" · ")).join(", "),
    })),
    variants: p.variants.map((v) => ({
      id: v.id,
      color: v.color,
      size: v.size,
      stock: v.stock,
      sku: v.sku,
      // RN-059: o código de barras da etiqueta (nasce no banco com a variação)
      barcode: v.barcode,
      // RN-118: o preço PRÓPRIO do tamanho (nulo = segue o modelo). É o que o
      // catálogo cobra por ele — a ficha precisa mostrar
      precoProprio: {
        varejo: precoProprioValido(v.retailPrice) ? v.retailPrice : null,
        atacado: precoProprioValido(v.wholesalePrice) ? v.wholesalePrice : null,
      },
      // ligado à Nuvemshop: o preço dele muda lá (a sincronização traz)
      naNuvemshop: !!v.nuvemshopId,
      dono: donoDoEstoque({ nuvemshopId: v.nuvemshopId, product: { jueriId: p.jueriId } }),
      // RN-053: a baixa desta peça ainda não foi confirmada pela Nuvemshop
      envioPendente: envioPendente.has(v.id),
    })),
  }));

  // categorias = as usadas em produtos + as criadas à mão (mesmo sem produto)
  const categories = [
    ...new Set([
      ...products.map((p) => p.category),
      ...parseCategoryOrder(company?.extraCategories),
    ]),
  ].sort();
  const collections = [
    ...new Set(products.map((p) => p.collection).filter(Boolean) as string[]),
  ].sort();
  const brands = [
    ...new Set(products.map((p) => p.brand).filter(Boolean) as string[]),
  ].sort();
  const colors = [
    ...new Set(products.flatMap((p) => p.variants.map((v) => v.color))),
  ].sort();
  const sizes = ordenarTamanhos([
    ...new Set(products.flatMap((p) => p.variants.map((v) => v.size))),
  ]);

  // monitor de estoque: todas as variações de produtos ativos. O filtro pelo
  // limite acontece no cliente (ao vivo), pra atualizar na hora que o dono
  // muda o número — sem recarregar a página.
  const threshold = company?.lowStockThreshold ?? 5;
  // RN-051: o monitor segue a MESMA régua do Dashboard e do Estoque —
  // mínimo da peça > da categoria > da loja (senão o cartão dizia 7 e a
  // lista aqui mostrava 3)
  const minimosPorCategoria = new Map(
    (
      await db.estoqueMinimoCategoria.findMany({
        where: { companyId: user.companyId },
        select: { category: true, minStock: true },
      })
    ).map((m) => [m.category, m.minStock])
  );
  // a peça que vende sob encomenda (RN-076) fica fora do monitor — a MESMA
  // régua do Estoque e do Dashboard (negativo nela é esperado)
  const activeVariations: LowStockRow[] = products
    .filter((p) => p.active)
    .flatMap((p) => {
      const proprio = p.minStock ?? minimosPorCategoria.get(p.category);
      return p.variants.map((v) => ({
        product: p.name,
        color: v.color,
        size: v.size,
        stock: v.stock,
        ...(proprio != null ? { minimo: proprio } : {}),
        sobEncomenda: vendeSobEncomenda({
          peca: p.sobEncomenda,
          categoria: catsSobEncomenda.has(p.category),
          jueriId: p.jueriId,
        }),
      }));
    });

  return (
    <div className="max-w-7xl mx-auto">
      <PageHeader
        title="Produtos"
        subtitle={`${items.length} produto${items.length === 1 ? "" : "s"} no catálogo da loja.`}
        action={
          company && (
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              {(isManagerUp(user) || isSupport(user)) && <CategoryManager />}
              {isManagerUp(user) && <SkuManager />}
              {podeReajustarPreco(user) && <ReajustePreco categories={categories} />}
              {isManagerUp(user) && <ExportCatalog />}
              {isManagerUp(user) && <PhotoDoctor />}
              <a
                href={`/api/qrcode?url=${encodeURIComponent(
                  catalogUrl(company.slug).startsWith("http")
                    ? catalogUrl(company.slug)
                    : `https://www.atacadopro.com${catalogUrl(company.slug)}`
                )}`}
                download={`qr-catalogo-${company.slug}.svg`}
                title="Baixar QR Code do catálogo (imprimir na sacola, vitrine...)"
                className="flex items-center gap-1.5 rounded-xl border border-gray-200 hover:border-brand-300 text-gray-600 text-sm font-medium px-3.5 py-2.5 transition"
              >
                <QrCode className="size-4" />
                <span className="hidden sm:inline">QR Code</span>
              </a>
              <a
                href={catalogUrl(company.slug)}
                target="_blank"
                className="flex items-center gap-1.5 rounded-xl border border-brand-200 bg-brand-50 hover:bg-brand-100 text-brand-700 text-sm font-medium px-4 py-2.5 transition"
              >
                <ExternalLink className="size-4" />
                <span className="hidden sm:inline">Catálogo do cliente</span>
                <span className="sm:hidden">Catálogo</span>
              </a>
            </div>
          )
        }
      />
      <StockMonitor
        variations={activeVariations}
        threshold={threshold}
        canManage={isManagerUp(user)}
        canToggleHide
        hideOutOfStock={company?.catalogHideOutOfStock ?? false}
      />
      <ProductsView
        initial={items}
        categories={categories}
        collections={collections}
        brands={brands}
        colors={colors}
        sizes={sizes}
        libraryColors={libraryColors.map((c) => ({ name: c.name, hex: c.hex }))}
        librarySizes={librarySizes.map((s) => s.name)}
        mediaLibrary={company?.mediaLibraryEnabled ?? false}
        // mesma régua do gerenciador de categorias: gerência + suporte
        canOrganize={isManagerUp(user) || isSupport(user)}
        // loja sem variação de cor (semijoias): a grade pede só o tamanho
        semCores={company?.catalogHideColors ?? false}
        // o crachá do card diz POR QUE a peça está fora do catálogo
        ocultaSemEstoque={company?.catalogHideOutOfStock ?? false}
        // módulo Etiquetas (RN-059): botão de imprimir a grade e o código na ficha
        etiquetas={company?.etiquetasEnabled ?? false}
      />
    </div>
  );
}
