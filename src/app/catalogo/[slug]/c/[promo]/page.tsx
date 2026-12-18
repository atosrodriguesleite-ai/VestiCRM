import { lerEnquadramento } from "@/lib/enquadramento";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { catalogPrice } from "@/lib/orders";
import { db } from "@/lib/db";
import { enderecoDaLogo } from "@/lib/catalogo/logo-da-loja";
import { imageHref } from "@/lib/img";
import {
  parseCategoryDescriptions,
  parseCategoryOrder,
  parseCategoryTypes,
} from "@/lib/categories";
import { disponivelNaVitrine } from "@/lib/catalogo/teto-do-estoque";
import { vendeSobEncomenda } from "@/lib/sob-encomenda";
import { categoriasSobEncomenda } from "@/lib/sob-encomenda-data";
import { ondeNaoEscondePorEstoque } from "@/lib/catalogo/sob-encomenda-na-vitrine";
import { parseCategoryUnits, unidadeDaLoja, unidadeDaPeca } from "@/lib/catalogo/unidade";
import { precosDoTamanhoNaVitrine } from "@/lib/catalogo/preco-na-vitrine";
import { precoDoTamanho } from "@/lib/preco-por-tamanho";
import { PublicCatalog, type CatalogProduct } from "../../public-catalog";

export const dynamic = "force-dynamic";

/**
 * Catálogo de CAMPANHA — vitrine à parte com produtos selecionados e
 * desconto próprio. O catálogo geral da loja continua intacto; aqui os
 * preços já aparecem com o desconto aplicado (e o original riscado).
 */

/** Preço com desconto da campanha, arredondado a centavos. */
const off = (v: number, discount: number) =>
  Math.round(v * (1 - discount / 100) * 100) / 100;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; promo: string }>;
}): Promise<Metadata> {
  const { slug, promo } = await params;
  const company = await db.company.findUnique({ where: { slug } });
  const pc = company
    ? await db.promoCatalog.findUnique({
        where: { companyId_slug: { companyId: company.id, slug: promo } },
      })
    : null;
  return {
    title:
      company && pc
        ? `${pc.name} — ${company.name}`
        : "Catálogo de campanha",
    // a prévia do link no WhatsApp fala a língua da loja (RN-068)
    description:
      pc && company ? `${pc.discount}% OFF em ${unidadeDaLoja(company).plural} selecionadas` : undefined,
  };
}

export default async function PromoCatalogPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; promo: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { slug, promo } = await params;
  const sp = await searchParams;
  const company = await db.company.findUnique({ where: { slug } });
  // loja suspensa sai do ar também nos catálogos de campanha
  if (!company || company.suspended) notFound();

  const pc = await db.promoCatalog.findUnique({
    where: { companyId_slug: { companyId: company.id, slug: promo } },
    include: { products: { select: { productId: true } } },
  });
  if (!pc || !pc.active || pc.products.length === 0) notFound();
  const selected = pc.products.map((p) => p.productId);

  // as categorias que vendem SOB ENCOMENDA (RN-076) — a mesma régua do
  // catálogo normal, nos dois produtores da vitrine (lida junto das cores)
  const [catsSobEncomenda, customColors] = await Promise.all([
    categoriasSobEncomenda(company.id),
    db.companyColor.findMany({
      where: { companyId: company.id },
      select: { name: true, hex: true },
    }),
  ]);
  const [products] = await Promise.all([
    db.product.findMany({
      // vitrine da campanha: também só com foto (item sem foto fica oculto);
      // e esconde os sem estoque quando a loja ativa essa opção (menos a
      // peça sob encomenda, RN-076)
      where: {
        companyId: company.id,
        active: true,
        id: { in: selected },
        images: { some: {} },
        ...(company.catalogHideOutOfStock ? ondeNaoEscondePorEstoque(catsSobEncomenda) : {}),
      },
      include: {
        images: { orderBy: { order: "asc" }, select: { id: true, color: true, enquadramento: true } },
        variants: { orderBy: [{ color: "asc" }, { size: "asc" }] },
      },
      orderBy: [{ collection: "desc" }, { name: "asc" }],
    }),
  ]);
  if (products.length === 0) notFound();

  // a escada da unidade (RN-068): loja e categorias lidas uma vez para todas
  const unidadeLoja = unidadeDaLoja(company);
  const unidadesPorCategoria = parseCategoryUnits(company.categoryUnits);

  const items: CatalogProduct[] = products.map((p) => ({
    id: p.id,
    name: p.name,
    sku: p.sku,
    category: p.category,
    collection: p.collection,
    description: p.description,
    // preços JÁ com o desconto da campanha (o original vai riscado ao lado)
    retailPrice: off(p.retailPrice, pc.discount),
    wholesalePrice: off(p.wholesalePrice, pc.discount),
    // preço da vitrine desta loja, já com o desconto do link promocional
    precoCatalogo: off(catalogPrice(p, company.catalogPriceMode), pc.discount),
    originalRetailPrice: p.retailPrice,
    minQuantity: p.minQuantity,
    tags: p.tags,
    // "peça", "conjunto", "kit"… resolvido AQUI, no servidor (RN-068)
    unidade: unidadeDaPeca(p, unidadesPorCategoria, unidadeLoja),
    images: p.images.map((i) => ({
      url: imageHref(i.id),
      color: i.color,
      enquadramento: lerEnquadramento(i.enquadramento),
    })),
    variants: p.variants.map((v) => {
      // o preço próprio do tamanho (RN-118), com o desconto da campanha — a
      // mesma conta do catálogo normal; o riscado segue a régua DESTA
      // vitrine, que risca o varejo cheio
      const doTamanho = precosDoTamanhoNaVitrine(p, v, {
        modo: company.catalogPriceMode,
        comDesconto: (n) => off(n, pc.discount),
        temDesconto: true,
      });
      if (doTamanho.preco !== undefined) {
        doTamanho.precoCheio = precoDoTamanho(p.retailPrice, v.retailPrice);
      }
      return {
      color: v.color,
      size: v.size,
      ...doTamanho,
      // QUANTAS há (RN-067): a quantidade da vitrine para neste teto — salvo
      // a peça sob encomenda (RN-076), que recebe o teto da linha
      disponivel: disponivelNaVitrine(
        v.stock,
        vendeSobEncomenda({
          peca: p.sobEncomenda,
          categoria: catsSobEncomenda.has(p.category),
          jueriId: p.jueriId,
        })
      ),
      };
    }),
  }));

  return (
    <PublicCatalog
      storeSlug={company.slug}
      storeName={company.name}
      tagline={company.tagline}
      whatsapp={company.whatsapp}
      minOrder={company.minOrder}
      minOrderMode={company.minOrderMode as "NONE" | "PECAS" | "VALOR"}
      minOrderValue={company.minOrderValue}
      products={items}
      categoryOrder={parseCategoryOrder(company.categoryOrder)}
      categoryDescriptions={parseCategoryDescriptions(company.categoryDescriptions)}
      categoryTypes={parseCategoryTypes(company.categoryTypes)}
      unidadeDaLoja={unidadeLoja}
      promo={{ name: pc.name, slug: pc.slug, discount: pc.discount }}
      logoSize={company.catalogLogoSize as "normal" | "grande"}
      // mesma régua do catálogo geral: cor esgotada some quando a chave está ligada
      hideSoldOut={company.catalogHideOutOfStock}
      hideColors={company.catalogHideColors}
      identity={{
        // a logo vai por ENDEREÇO, nunca dentro da página (RN-070): embutida,
        // ela segurava a primeira pintura e o catálogo abria em tela preta
        logoUrl: enderecoDaLogo(company),
        primary: company.catalogPrimary,
        secondary: company.catalogSecondary,
        bg: company.catalogBg,
        font: company.catalogFont,
      }}
      customColors={customColors}
      tracking={{
        ref: sp.ref ?? null,
        c: sp.c ?? null,
        utm_source: sp.utm_source ?? null,
        utm_medium: sp.utm_medium ?? null,
        // a campanha entra sozinha na atribuição da Inteligência Comercial
        utm_campaign: sp.utm_campaign ?? pc.slug,
        utm_term: sp.utm_term ?? null,
        utm_content: sp.utm_content ?? null,
      }}
    />
  );
}
