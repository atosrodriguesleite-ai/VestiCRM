"use client";

/* eslint-disable @next/next/no-img-element */

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Portal } from "@/components/portal";
import { useRouter } from "next/navigation";
import { Copy, Split, Check, Crop, History, Images, Loader2, Lock, Package, Palette, Plus, Printer, Search, Sparkles, Star, Trash2, Upload, Wand2, X } from "lucide-react";
import { ImagemEnquadrada } from "@/components/imagem-enquadrada";
import { EnquadrarFoto } from "@/components/produto/enquadrar-foto";
import { mesmoEnquadramento, type Enquadramento } from "@/lib/enquadramento";

/** uma foto na ficha: existente (com id) ou nova (data-URL), com etiqueta de cor e janela (RN-107) */
type FotoDaFicha = { id?: string; url: string; color?: string | null; enquadramento?: Enquadramento | null };
import { brl, numeroBR } from "@/lib/format";
import { tamanhosDaFicha } from "@/lib/preco-por-tamanho";
import { Card, EmptyState } from "@/components/ui";
import { fileToDataUrl } from "@/lib/upload";
import { ImportCatalog } from "./import-catalog";
import { casaTexto } from "@/lib/busca";
import { avisoDaRecusa } from "@/lib/sessao";
import { sugerirEmLote, type SugestaoDeCategoria } from "@/lib/organizar-catalogo";
import { motivoOculto } from "@/lib/catalogo/visibilidade";
import { DICA_DO_DONO, NOME_DO_DONO, type DonoExterno } from "@/lib/estoque/dono-do-estoque";
import { ImprimirEtiquetas } from "@/components/imprimir-etiquetas";
import { CriarOutrasCores } from "./outras-cores";

type LibraryColor = { name: string; hex: string };

/** Resposta do conferidor (`GET /api/products/[id]/catalogo`). */
type ConferenciaCatalogo = {
  lojaSuspensa: boolean;
  catalogoGeral: {
    url: string;
    aparece: boolean;
    motivo: string | null;
    comoResolver: string | null;
  };
  cores: { cor: string; pecas: number; aparece: boolean }[];
  campanhas: { nome: string; url: string; inclui: boolean }[];
};

type StockMov = {
  id: string;
  variacao: string;
  type: "ENTRADA" | "SAIDA" | "AJUSTE";
  quantity: number;
  reason: string;
  createdAt: string;
};

export type ProductItem = {
  id: string;
  name: string;
  sku: string;
  category: string;
  brand: string | null;
  collection: string | null;
  description: string | null;
  /** composição (tecido) da peça — vazio usa a da categoria (etiqueta de composição, RN-059) */
  composition: string | null;
  /** como chamar a unidade DESTA peça no catálogo (RN-068) — vazio segue categoria/loja */
  unidadeSingular: string | null;
  unidadePlural: string | null;
  costPrice: number;
  wholesalePrice: number;
  retailPrice: number;
  minQuantity: number;
  weightGrams: number | null; // peso da peça (g) para cotar frete
  active: boolean;
  tags: string | null;
  /** peça espelhada da loja online — muda o conselho quando ela está inativa */
  nuvemshopId: string | null;
  /** RN-076: a chavinha da peça (null = segue a categoria), se a categoria está ligada e se a peça é do Jueri (não aceita) */
  sobEncomenda: boolean | null;
  categoriaSobEncomenda: boolean;
  vinculada: boolean;
  /** alguma variação espelha a Nuvemshop (a ficha avisa que lá vai zero quando dever) */
  temVariacaoNaNuvemshop: boolean;
  /** RN-056/RN-057: quem manda em cada preço (null = a loja, aqui); `espelhaVarejo` = o varejo daqui vai para lá */
  precoDono: { atacado: DonoExterno | null; varejo: DonoExterno | null; espelhaVarejo: DonoExterno | null };
  /** RN-057: varejo mudado aqui que a Nuvemshop ainda não confirmou ("enviando") ou que ela não aceitou ("falhou") */
  precoPendenteNuvemshop: { estado: "enviando" | "falhou"; motivo: string | null } | null;
  // fotos em ordem — a primeira é a CAPA (aparece na grade e no catálogo)
  images: { id: string; url: string; color?: string | null; enquadramento?: Enquadramento | null }[];
  /** RN-050: cores que já são de OUTRO produto na Nuvemshop (separáveis em produto próprio) */
  separaveis?: { nsProdutoId: string; variantIds: string[]; rotulo: string }[];
  variants: {
    id: string;
    color: string;
    size: string;
    stock: number;
    sku: string | null;
    /** RN-059: código de barras da etiqueta de embalagem (EAN-13 interno, nasce no banco) */
    barcode: string | null;
    /** quem manda no estoque desta variação (RN-050): null = a loja, aqui */
    dono: DonoExterno | null;
    /** RN-053: baixa ainda não confirmada pela Nuvemshop (⚠️ na linha) */
    envioPendente?: boolean;
    /** RN-118: o preço próprio deste tamanho (nulo = segue o modelo) — é o que o catálogo cobra */
    precoProprio?: { varejo: number | null; atacado: number | null };
    naNuvemshop?: boolean;
  }[];
};

export function totalStock(p: ProductItem) {
  return p.variants.reduce((s, v) => s + v.stock, 0);
}

/** Produto "sem SKU": o código do produto está vazio OU alguma variação sem SKU. */
export function missingSku(p: ProductItem) {
  if (!p.sku?.trim()) return true;
  return p.variants.some((v) => !v.sku?.trim());
}

export function ProductsView({
  initial,
  categories,
  collections,
  brands,
  colors,
  sizes,
  libraryColors,
  librarySizes,
  mediaLibrary = false,
  canOrganize = false,
  semCores = false,
  ocultaSemEstoque = false,
  etiquetas = false,
}: {
  initial: ProductItem[];
  categories: string[];
  collections: string[];
  brands: string[];
  colors: string[];
  sizes: string[];
  libraryColors: LibraryColor[];
  librarySizes: string[];
  mediaLibrary?: boolean;
  /** gerência/suporte: seleção em massa + sugestão automática de categoria */
  canOrganize?: boolean;
  /** loja sem variação de cor (semijoias): a grade pede só o tamanho */
  semCores?: boolean;
  /** chave "esconder sem estoque" ligada: o crachá do card explica o sumiço */
  ocultaSemEstoque?: boolean;
  /** módulo Etiquetas ligado (RN-059): imprimir a grade e ver o código na ficha */
  etiquetas?: boolean;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [collection, setCollection] = useState("");
  const [brand, setBrand] = useState("");
  const [color, setColor] = useState("");
  const [size, setSize] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [onlyStock, setOnlyStock] = useState(false);
  const [onlyNoPhoto, setOnlyNoPhoto] = useState(false);
  const [onlyNoSku, setOnlyNoSku] = useState(false);
  const [onlyHidden, setOnlyHidden] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [detail, setDetail] = useState<ProductItem | null>(null);

  /**
   * FORA DO CATÁLOGO: o motivo de cada peça, calculado uma vez só.
   * É a mesma régua da vitrine pública (lib/catalogo/visibilidade.ts) — a tela
   * não repete regra nenhuma, senão as duas desencontram com o tempo.
   */
  const ocultos = useMemo(() => {
    const mapa = new Map<string, ReturnType<typeof motivoOculto>>();
    for (const p of initial) {
      mapa.set(p.id, motivoOculto(p, { esconderSemEstoque: ocultaSemEstoque }));
    }
    return mapa;
  }, [initial, ocultaSemEstoque]);

  const hiddenCount = useMemo(
    () => [...ocultos.values()].filter(Boolean).length,
    [ocultos]
  );
  // ---- Organizador de catálogo (loja nova com centenas de peças) ----
  // modo seleção: tocar no card marca/desmarca em vez de abrir o produto
  const [organizando, setOrganizando] = useState(false);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [catDestino, setCatDestino] = useState("");
  const [aplicando, setAplicando] = useState(false);
  const [showSugestoes, setShowSugestoes] = useState(false);

  function alternarSelecao(id: string) {
    setSelecionados((prev) => {
      const novo = new Set(prev);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }

  async function aplicarCategoria() {
    const categoria = catDestino.trim();
    if (!categoria || selecionados.size === 0 || aplicando) return;
    setAplicando(true);
    const res = await fetch("/api/products/organizar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itens: [...selecionados].map((id) => ({ id, category: categoria })),
      }),
    });
    setAplicando(false);
    if (res.ok) {
      setSelecionados(new Set());
      setCatDestino("");
      setOrganizando(false);
      router.refresh();
    } else {
      const data = await res.json().catch(() => null);
      alert(avisoDaRecusa(res.status, data, "Não foi possível aplicar. Tente de novo."));
    }
  }

  const filtered = useMemo(
    () =>
      initial.filter((p) => {
        if (
          q &&
          !casaTexto(p.name, q) &&
          !casaTexto(p.sku, q)
        )
          return false;
        if (category && p.category !== category) return false;
        if (collection && p.collection !== collection) return false;
        if (brand && p.brand !== brand) return false;
        if (color && !p.variants.some((v) => v.color === color)) return false;
        if (size && !p.variants.some((v) => v.size === size)) return false;
        if (maxPrice && p.retailPrice > Number(maxPrice)) return false;
        if (onlyStock && totalStock(p) === 0) return false;
        if (onlyNoPhoto && p.images.length > 0) return false;
        if (onlyNoSku && !missingSku(p)) return false;
        if (onlyHidden && !ocultos.get(p.id)) return false;
        return true;
      }),
    [initial, q, category, collection, brand, color, size, maxPrice, onlyStock, onlyNoPhoto, onlyNoSku, onlyHidden, ocultos]
  );

  // quantos itens estão sem foto (ajuda a priorizar depois da importação)
  const noPhotoCount = useMemo(() => initial.filter((p) => p.images.length === 0).length, [initial]);
  // sem SKU: o produto OU alguma variação sem código (essencial p/ casar integrações)
  const noSkuCount = useMemo(() => initial.filter(missingSku).length, [initial]);

  const select =
    "rounded-xl border border-gray-200 bg-white px-2.5 py-2 text-xs outline-none focus:border-brand-400 transition";

  return (
    <>
      {/* filtros */}
      <div className="flex flex-wrap gap-2 mb-4 items-center">
        <div className="relative flex-1 min-w-44">
          <Search className="size-4 text-gray-300 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por nome ou SKU..."
            className="w-full rounded-xl bg-white border border-gray-200 pl-9 pr-3 py-2 text-sm outline-none focus:border-brand-400 transition"
          />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={select}>
          <option value="">Categoria</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={color} onChange={(e) => setColor(e.target.value)} className={select}>
          <option value="">Cor</option>
          {colors.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={size} onChange={(e) => setSize(e.target.value)} className={select}>
          <option value="">Tamanho</option>
          {sizes.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select value={collection} onChange={(e) => setCollection(e.target.value)} className={select}>
          <option value="">Coleção</option>
          {collections.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={brand} onChange={(e) => setBrand(e.target.value)} className={select}>
          <option value="">Marca</option>
          {brands.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <input
          value={maxPrice}
          onChange={(e) => setMaxPrice(e.target.value.replace(/\D/g, ""))}
          placeholder="Preço até"
          inputMode="numeric"
          className={`${select} w-24`}
        />
        <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
          <input
            type="checkbox"
            checked={onlyStock}
            onChange={(e) => setOnlyStock(e.target.checked)}
            className="size-3.5 accent-brand-600"
          />
          Com estoque
        </label>
        {noPhotoCount > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer" title="Mostrar só os produtos que ainda não têm foto">
            <input
              type="checkbox"
              checked={onlyNoPhoto}
              onChange={(e) => setOnlyNoPhoto(e.target.checked)}
              className="size-3.5 accent-brand-600"
            />
            Sem foto
            <span className="rounded-full bg-amber-100 text-amber-700 text-[10px] font-semibold px-1.5 py-0.5">{noPhotoCount}</span>
          </label>
        )}
        {noSkuCount > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer" title="Produtos em que o próprio produto ou alguma variação está sem SKU (código)">
            <input
              type="checkbox"
              checked={onlyNoSku}
              onChange={(e) => setOnlyNoSku(e.target.checked)}
              className="size-3.5 accent-brand-600"
            />
            Sem SKU
            <span className="rounded-full bg-rose-100 text-rose-700 text-[10px] font-semibold px-1.5 py-0.5">{noSkuCount}</span>
          </label>
        )}
        {hiddenCount > 0 && (
          <label
            className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer"
            title="Peças que a cliente NÃO vê no catálogo. Abra cada uma para ver o motivo e o que fazer."
          >
            <input
              type="checkbox"
              checked={onlyHidden}
              onChange={(e) => setOnlyHidden(e.target.checked)}
              className="size-3.5 accent-brand-600"
            />
            Fora do catálogo
            <span className="rounded-full bg-gray-800 text-white text-[10px] font-semibold px-1.5 py-0.5">{hiddenCount}</span>
          </label>
        )}
        <div className="ml-auto flex items-center gap-2">
          {canOrganize && initial.length > 0 && (
            <button
              onClick={() => {
                setOrganizando((v) => !v);
                setSelecionados(new Set());
              }}
              className={`flex items-center gap-1.5 rounded-xl border text-sm font-medium px-3 py-2 transition ${
                organizando
                  ? "border-brand-400 bg-brand-50 text-brand-700"
                  : "border-gray-200 bg-white text-gray-600 hover:border-brand-300"
              }`}
              title="Organizar categorias em massa (selecionar vários produtos)"
            >
              <Wand2 className="size-4" />
              <span className="hidden sm:inline">Organizar</span>
            </button>
          )}
          <ImportCatalog />
          <button
            onClick={() => setShowNew(true)}
            className="flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 transition"
          >
            <Plus className="size-4" />
            <span className="hidden sm:inline">Novo produto</span>
            <span className="sm:hidden">Novo</span>
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card>
          {/* loja sem NENHUM produto ganha o caminho pronto; se é só filtro
              apertado, o texto continua falando de filtro (não confunde) */}
          <EmptyState
            icon={<Package />}
            title={
              initial.length === 0
                ? "Seu catálogo ainda está vazio"
                : "Nenhum produto encontrado"
            }
            hint={
              initial.length === 0
                ? "Cadastre a primeira peça para começar a montar sua vitrine."
                : "Ajuste os filtros ou a busca para ver outros produtos."
            }
            action={
              initial.length === 0 ? (
                <button
                  onClick={() => setShowNew(true)}
                  className="flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 transition"
                >
                  <Plus className="size-4" />
                  Cadastrar meu primeiro produto
                </button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
          {filtered.map((p) => {
            const stock = totalStock(p);
            const oculto = ocultos.get(p.id) ?? null;
            const marcado = organizando && selecionados.has(p.id);
            return (
              <button
                key={p.id}
                // no modo organizar, o toque MARCA (não abre o produto)
                onClick={() => (organizando ? alternarSelecao(p.id) : setDetail(p))}
                className={`text-left bg-white rounded-2xl border shadow-card hover:shadow-pop transition overflow-hidden group ${
                  marcado ? "border-brand-500 ring-2 ring-brand-200" : "border-gray-100"
                }`}
              >
                <div className="aspect-square bg-gray-50 relative overflow-hidden">
                  {organizando && (
                    <span
                      className={`absolute top-2 right-2 z-10 size-6 rounded-full border-2 flex items-center justify-center ${
                        marcado
                          ? "bg-brand-600 border-brand-600 text-white"
                          : "bg-white/90 border-gray-300 text-transparent"
                      }`}
                    >
                      <Check className="size-4" />
                    </span>
                  )}
                  {p.images[0] ? (
                    <img
                      src={p.images[0].url}
                      alt={p.name}
                      // corte ancorado no TOPO: nunca corta a cabeça da modelo
                      className="w-full h-full object-cover object-top group-hover:scale-[1.03] transition"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-gray-200">
                      <Package className="size-10" />
                    </div>
                  )}
                  {/* UM crachá só, vindo da MESMA régua da vitrine
                      (lib/catalogo/visibilidade.ts). Passar o mouse mostra o
                      motivo e o próximo passo; a explicação inteira fica na
                      ficha da peça. */}
                  {oculto ? (
                    <span
                      title={`${oculto.motivo} ${oculto.comoResolver}`}
                      className="absolute top-2 left-2 bg-gray-900/85 text-white text-[10px] font-medium rounded-full px-2 py-0.5"
                    >
                      {oculto.curto}
                    </span>
                  ) : (
                    stock === 0 && (
                      <span
                        title="A peça aparece no catálogo, mas esgotada (a cliente não consegue pedir)."
                        className="absolute top-2 left-2 bg-rose-600/90 text-white text-[10px] font-medium rounded-full px-2 py-0.5"
                      >
                        Sem estoque
                      </span>
                    )
                  )}
                  {p.images.length > 1 && (
                    <span className="absolute bottom-2 right-2 bg-black/55 text-white text-[10px] font-medium rounded-full px-2 py-0.5">
                      {p.images.length} fotos
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <p className="text-sm font-semibold leading-tight line-clamp-2">
                    {p.name}
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    {p.sku} · {p.category}
                  </p>
                  <div className="flex items-baseline justify-between mt-2">
                    <span className="text-sm font-semibold text-brand-700">
                      {brl(p.retailPrice)}
                    </span>
                    <span className="text-[11px] text-gray-400 tabular-nums">
                      {stock} un.
                    </span>
                  </div>
                  {p.wholesalePrice > 0 && (
                    <p className="text-[10px] text-gray-400 mt-0.5">
                      Atacado {brl(p.wholesalePrice)} (mín. {p.minQuantity})
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* barra do organizador: flutua acima do menu de baixo no celular */}
      {organizando && (
        <Portal>
          <div className="fixed inset-x-0 bottom-20 md:bottom-6 z-40 px-3 flex justify-center">
            <div className="w-full max-w-3xl rounded-2xl bg-white border border-brand-200 shadow-pop p-3 flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-brand-700 tabular-nums shrink-0">
                {selecionados.size} selecionado{selecionados.size === 1 ? "" : "s"}
              </span>
              <button
                onClick={() =>
                  setSelecionados(
                    selecionados.size === filtered.length
                      ? new Set()
                      : new Set(filtered.map((p) => p.id))
                  )
                }
                className="text-xs font-medium text-gray-500 hover:text-brand-600 transition shrink-0"
              >
                {selecionados.size === filtered.length ? "Limpar" : `Marcar os ${filtered.length} da tela`}
              </button>
              <input
                value={catDestino}
                onChange={(e) => setCatDestino(e.target.value)}
                list="cats-organizador"
                placeholder="Escolher ou CRIAR categoria (digite o nome)..."
                className="flex-1 min-w-36 rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-brand-400 transition"
              />
              <datalist id="cats-organizador">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {/* digitou um nome que não existe? avisa que vai NASCER agora —
                  a categoria nova é criada junto com a aplicação, sem passo extra */}
              {catDestino.trim() &&
                !categories.some(
                  (c) => c.toLowerCase() === catDestino.trim().toLowerCase()
                ) && (
                  <span className="basis-full text-[11px] font-medium text-emerald-600 -mt-1">
                    ✨ A categoria nova “{catDestino.trim()}” será criada ao aplicar
                  </span>
                )}
              <button
                onClick={aplicarCategoria}
                disabled={!catDestino.trim() || selecionados.size === 0 || aplicando}
                className="flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 transition disabled:opacity-40 shrink-0"
              >
                {aplicando ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                Aplicar
              </button>
              <button
                onClick={() => setShowSugestoes(true)}
                className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-700 text-sm font-medium px-3 py-2 hover:border-amber-300 transition shrink-0"
                title="O sistema lê o NOME das peças e sugere a categoria — você revisa antes de aplicar"
              >
                <Sparkles className="size-4" />
                <span className="hidden sm:inline">Sugerir pelo nome</span>
                <span className="sm:hidden">Sugerir</span>
              </button>
              <button
                onClick={() => {
                  setOrganizando(false);
                  setSelecionados(new Set());
                }}
                className="p-2 text-gray-400 hover:text-gray-600 transition shrink-0"
                title="Sair do modo organizar"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        </Portal>
      )}

      {showSugestoes && (
        <SugestoesModal
          produtos={filtered}
          categorias={categories}
          onClose={() => setShowSugestoes(false)}
          onDone={() => {
            setShowSugestoes(false);
            setOrganizando(false);
            setSelecionados(new Set());
            router.refresh();
          }}
        />
      )}

      {detail && (
        <ProductDetailModal
          product={detail}
          libraryColors={libraryColors}
          librarySizes={librarySizes}
          categories={categories}
          collections={collections}
          brands={brands}
          mediaLibrary={mediaLibrary}
          semCores={semCores}
          ocultaSemEstoque={ocultaSemEstoque}
          etiquetas={etiquetas}
          onClose={() => setDetail(null)}
          onChanged={() => {
            setDetail(null);
            router.refresh();
          }}
        />
      )}
      {showNew && (
        <NewProductModal
          libraryColors={libraryColors}
          librarySizes={librarySizes}
          categories={categories}
          collections={collections}
          brands={brands}
          mediaLibrary={mediaLibrary}
          semCores={semCores}
          onClose={() => setShowNew(false)}
          onCreated={() => {
            setShowNew(false);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

/**
 * PRÉVIA DA SUGESTÃO AUTOMÁTICA — o motor lê o nome de cada peça e sugere a
 * categoria; a loja desmarca o que discordar e só então aplica. Mostra
 * agrupado por categoria de destino para a revisão ser rápida ("esses 40
 * viram Vestidos — confere?").
 */
function SugestoesModal({
  produtos,
  categorias,
  onClose,
  onDone,
}: {
  produtos: ProductItem[];
  categorias: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const sugestoes = useMemo(
    () =>
      sugerirEmLote(
        produtos.map((p) => ({ id: p.id, name: p.name, category: p.category })),
        categorias
      ),
    [produtos, categorias]
  );
  const [aceitas, setAceitas] = useState<Set<string>>(
    () => new Set(sugestoes.map((s) => s.id))
  );
  const [salvando, setSalvando] = useState(false);

  const grupos = useMemo(() => {
    const map = new Map<string, SugestaoDeCategoria[]>();
    for (const s of sugestoes) {
      const lista = map.get(s.sugerida) ?? [];
      lista.push(s);
      map.set(s.sugerida, lista);
    }
    return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [sugestoes]);

  async function aplicar() {
    if (aceitas.size === 0 || salvando) return;
    setSalvando(true);
    const res = await fetch("/api/products/organizar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itens: sugestoes
          .filter((s) => aceitas.has(s.id))
          .map((s) => ({ id: s.id, category: s.sugerida })),
      }),
    });
    setSalvando(false);
    if (res.ok) onDone();
    else {
      const data = await res.json().catch(() => null);
      alert(avisoDaRecusa(res.status, data, "Não foi possível aplicar. Tente de novo."));
    }
  }

  return (
    <Portal>
      <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center">
        <div className="absolute inset-0 bg-black/40 animate-fade-in" onClick={onClose} />
        <div className="relative bg-white w-full md:max-w-2xl md:rounded-2xl rounded-t-2xl shadow-pop max-h-[85vh] flex flex-col">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
            <div>
              <p className="font-semibold flex items-center gap-1.5">
                <Sparkles className="size-4 text-amber-500" />
                Sugestão automática de categorias
              </p>
              <p className="text-xs text-gray-400 mt-0.5">
                Lidas pelo NOME da peça · nada é aplicado sem a sua revisão
              </p>
            </div>
            <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600">
              <X className="size-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {sugestoes.length === 0 ? (
              <EmptyState
                icon={<Wand2 />}
                title="Nada para sugerir por aqui"
                hint="Os produtos da tela já estão em categorias compatíveis com o nome — ou o nome não diz o tipo da peça. Use a seleção em massa para os casos manuais."
              />
            ) : (
              <div className="space-y-4">
                {grupos.map(([categoria, lista]) => {
                  const todasDoGrupo = lista.every((s) => aceitas.has(s.id));
                  return (
                    <div key={categoria}>
                      <label className="flex items-center gap-2 mb-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={todasDoGrupo}
                          onChange={() =>
                            setAceitas((prev) => {
                              const novo = new Set(prev);
                              for (const s of lista) {
                                if (todasDoGrupo) novo.delete(s.id);
                                else novo.add(s.id);
                              }
                              return novo;
                            })
                          }
                          className="size-4 accent-brand-600"
                        />
                        <span className="text-sm font-semibold">
                          {categoria}
                          <span className="ml-1.5 text-xs font-normal text-gray-400">
                            {lista.length} peça{lista.length === 1 ? "" : "s"}
                          </span>
                        </span>
                      </label>
                      <div className="space-y-1 pl-6">
                        {lista.map((s) => (
                          <label
                            key={s.id}
                            className="flex items-center gap-2 text-xs cursor-pointer rounded-lg hover:bg-gray-50 px-2 py-1 -mx-2"
                          >
                            <input
                              type="checkbox"
                              checked={aceitas.has(s.id)}
                              onChange={() =>
                                setAceitas((prev) => {
                                  const novo = new Set(prev);
                                  if (novo.has(s.id)) novo.delete(s.id);
                                  else novo.add(s.id);
                                  return novo;
                                })
                              }
                              className="size-3.5 accent-brand-600 shrink-0"
                            />
                            <span className="truncate flex-1">{s.nome}</span>
                            <span className="text-gray-400 shrink-0">
                              {s.atual || "sem categoria"} →{" "}
                              <b className="text-brand-700">{s.sugerida}</b>
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {sugestoes.length > 0 && (
            <div className="px-5 py-4 border-t border-gray-100 flex items-center justify-between gap-3">
              <span className="text-xs text-gray-400">
                {aceitas.size} de {sugestoes.length} marcadas
              </span>
              <button
                onClick={aplicar}
                disabled={aceitas.size === 0 || salvando}
                className="flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-5 py-2.5 transition disabled:opacity-40"
              >
                {salvando ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                Aplicar {aceitas.size} mudança{aceitas.size === 1 ? "" : "s"}
              </button>
            </div>
          )}
        </div>
      </div>
    </Portal>
  );
}

/** Editor completo do produto: foto (upload), textos, preços, grade e estoque. */
function ProductDetailModal({
  product,
  libraryColors,
  librarySizes,
  categories,
  collections,
  brands,
  mediaLibrary = false,
  semCores = false,
  ocultaSemEstoque = false,
  etiquetas = false,
  onClose,
  onChanged,
}: {
  product: ProductItem;
  libraryColors: LibraryColor[];
  librarySizes: string[];
  categories: string[];
  collections: string[];
  brands: string[];
  mediaLibrary?: boolean;
  semCores?: boolean;
  ocultaSemEstoque?: boolean;
  etiquetas?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [outrasCores, setOutrasCores] = useState(false);
  // RN-059: modal de impressão das etiquetas da grade inteira
  const [imprimindo, setImprimindo] = useState(false);
  const [newVariant, setNewVariant] = useState({
    // loja sem cores (semijoias): a cor não é pedida — nasce "Único"
    color: semCores ? "Único" : libraryColors[0]?.name ?? "",
    size: librarySizes[0] ?? "",
    stock: "5",
  });
  // a linha de nova variação já nasce preenchida (primeira cor, primeiro
  // tamanho, 5 peças). Só é "digitada de verdade" depois que a pessoa mexe —
  // é isso que separa o esquecimento do + de um campo intocado.
  const [novaMexida, setNovaMexida] = useState(false);
  const [avisoGrade, setAvisoGrade] = useState("");
  const [pendingAdds, setPendingAdds] = useState<
    { color: string; size: string; stock: number }[]
  >([]);
  const [form, setForm] = useState({
    name: product.name,
    sku: product.sku,
    category: product.category,
    brand: product.brand ?? "",
    collection: product.collection ?? "",
    description: product.description ?? "",
    composition: product.composition ?? "",
    unidadeSingular: product.unidadeSingular ?? "",
    unidadePlural: product.unidadePlural ?? "",
    costPrice: String(product.costPrice).replace(".", ","),
    wholesalePrice: String(product.wholesalePrice).replace(".", ","),
    retailPrice: String(product.retailPrice).replace(".", ","),
    minQuantity: String(product.minQuantity),
    weightGrams: product.weightGrams ? String(product.weightGrams) : "",
    tags: product.tags ?? "",
    // RN-076: "" segue a categoria; "sim"/"nao" a peça manda
    sobEncomenda: product.sobEncomenda === null ? "" : product.sobEncomenda ? "sim" : "nao",
  });
  // galeria em ordem — a posição 0 é a capa; a lista final vai inteira no save
  const [photos, setPhotos] = useState<FotoDaFicha[]>(product.images);
  const [stocks, setStocks] = useState<Record<string, string>>(
    Object.fromEntries(product.variants.map((v) => [v.id, String(v.stock)]))
  );
  // SKU por variação: chave de vínculo com a loja online (Nuvemshop)
  const [vskus, setVskus] = useState<Record<string, string>>(
    Object.fromEntries(product.variants.map((v) => [v.id, v.sku ?? ""]))
  );
  // COR por variação: dá pra trocar aqui mesmo e o catálogo já mostra a nova
  const [vcores, setVcores] = useState<Record<string, string>>(
    Object.fromEntries(product.variants.map((v) => [v.id, v.color]))
  );
  // RN-118: preço próprio por TAMANHO (um campo por tamanho, vale para todas
  // as cores dele). O texto de partida fica guardado: só viaja o que MUDOU
  const tamanhosDaPeca = useMemo(
    () =>
      tamanhosDaFicha(
        product.variants.map((v) => ({
          id: v.id,
          size: v.size,
          varejo: v.precoProprio?.varejo ?? null,
          atacado: v.precoProprio?.atacado ?? null,
        }))
      ),
    [product.variants]
  );
  const precosDePartida = useMemo(
    () =>
      Object.fromEntries(
        tamanhosDaPeca.map((t) => [
          t.size,
          { varejo: t.varejo ? textoDoPreco(t.varejo) : "", atacado: t.atacado ? textoDoPreco(t.atacado) : "" },
        ])
      ) as Record<string, { varejo: string; atacado: string }>,
    [tamanhosDaPeca]
  );
  const [precosTam, setPrecosTam] = useState(precosDePartida);
  // histórico de estoque desta peça (carrega sob demanda)
  const [hist, setHist] = useState<StockMov[] | null>(null);
  const [histBusy, setHistBusy] = useState(false);
  const [histAberto, setHistAberto] = useState(false);
  // conferidor de catálogo (resposta vinda do banco, não da tela)
  const [conf, setConf] = useState<ConferenciaCatalogo | null>(null);
  const [confBusy, setConfBusy] = useState(false);
  const [confAberto, setConfAberto] = useState(false);

  async function verHistorico() {
    if (histAberto) {
      setHistAberto(false);
      return;
    }
    setHistAberto(true);
    if (hist) return; // já carregado
    setHistBusy(true);
    const res = await fetch(`/api/products/${product.id}/movements`);
    const d = await res.json().catch(() => ({}));
    setHistBusy(false);
    if (res.ok) setHist(d.movimentos ?? []);
  }

  /**
   * CONFERIDOR: pergunta ao BANCO se a cliente está vendo esta peça.
   * O aviso amarelo cobre os motivos conhecidos; isto responde o caso em que
   * a peça está certa e a cliente continua sem ver — quase sempre porque o
   * link enviado foi o de uma CAMPANHA, que só tem as peças selecionadas.
   */
  async function conferirCatalogo() {
    if (confAberto) {
      setConfAberto(false);
      return;
    }
    setConfAberto(true);
    if (conf) return;
    setConfBusy(true);
    const res = await fetch(`/api/products/${product.id}/catalogo`);
    const d = await res.json().catch(() => null);
    setConfBusy(false);
    if (res.ok) setConf(d);
  }

  const num = (v: string) => parseFloat(v.replace(",", ".")) || 0;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    /**
     * NADA SE PERDE NA GRADE.
     *
     * Caso real (Toque Leve): a lojista escolheu a cor, o tamanho e a
     * quantidade, NÃO clicou no +, clicou em Salvar — e a cor nunca chegou ao
     * catálogo. O sistema descartava a linha em silêncio. Agora, se ela mexeu
     * na linha e a combinação ainda não está na grade, a gente pergunta.
     */
    let extras = pendingAdds;
    if (
      novaMexida &&
      newVariant.color &&
      newVariant.size &&
      !jaNaGrade(newVariant.color, newVariant.size)
    ) {
      const qtd = parseInt(newVariant.stock) || 0;
      const incluir = window.confirm(
        `Você escolheu ${newVariant.color} · ${newVariant.size} (${qtd} peça${qtd === 1 ? "" : "s"}) e não clicou no +.\n\nQuer incluir essa variação na grade?`
      );
      if (incluir) {
        extras = [
          ...pendingAdds,
          { color: newVariant.color, size: newVariant.size, stock: qtd },
        ];
        setPendingAdds(extras);
      }
      setNovaMexida(false);
    }

    // RN-118: o preço por tamanho que a pessoa MUDOU, variação a variação.
    // Vazio = volta a seguir o preço da peça; zero ou texto torto não salva
    const precoPorVariacao = new Map<string, { retailPrice?: number | null; wholesalePrice?: number | null }>();
    for (const t of tamanhosDaPeca) {
      for (const [lado, campo] of [["varejo", "retailPrice"], ["atacado", "wholesalePrice"]] as const) {
        const texto = (precosTam[t.size]?.[lado] ?? "").trim();
        if (texto === (precosDePartida[t.size]?.[lado] ?? "")) continue;
        const valor = texto === "" ? null : numeroBR(texto);
        if (valor !== null && !(valor > 0)) {
          alert(`O preço de ${lado} do tamanho ${t.size} não é um valor válido. Deixe em branco para seguir o preço da peça.`);
          return;
        }
        for (const id of t.ids) precoPorVariacao.set(id, { ...precoPorVariacao.get(id), [campo]: valor });
      }
    }

    setBusy(true);
    const encomendaEscolhida: boolean | null =
      form.sobEncomenda === "" ? null : form.sobEncomenda === "sim";
    const res = await fetch(`/api/products/${product.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.name,
        // código do modelo: em branco mantém o que já tinha
        sku: form.sku.trim() || undefined,
        category: form.category,
        brand: form.brand || null,
        collection: form.collection || null,
        description: form.description || null,
        composition: form.composition || null,
        unidadeSingular: form.unidadeSingular || null,
        unidadePlural: form.unidadePlural || null,
        costPrice: num(form.costPrice),
        // RN-056: preço de dono externo não viaja — o servidor recusaria
        // (e mandar o carregado faria a ficha ser recusada se a loja online
        // mudasse o preço entre abrir e salvar, o mesmo caso do estoque)
        wholesalePrice: product.precoDono.atacado ? undefined : num(form.wholesalePrice),
        // RN-057: em peça Nuvemshop o varejo só viaja se a pessoa MUDOU o
        // número — mandar o carregado empurraria para a loja online um preço
        // que ela já tinha mudado lá (achado da revisão)
        retailPrice: product.precoDono.varejo
          ? undefined
          : product.precoDono.espelhaVarejo && Math.abs(num(form.retailPrice) - product.retailPrice) < 0.005
            ? undefined
            : num(form.retailPrice),
        minQuantity: parseInt(form.minQuantity) || 1,
        weightGrams: parseInt(form.weightGrams) || null,
        tags: form.tags || null,
        // RN-076: só viaja quando a pessoa MUDOU (é regra da gerência; a
        // vendedora que edita a ficha não manda nada e o servidor não recusa)
        ...(encomendaEscolhida !== product.sobEncomenda ? { sobEncomenda: encomendaEscolhida } : {}),
        images: photos.map((ph) => {
          // RN-107: a janela só viaja quando a pessoa MUDOU (ausente
          // preserva; null tira) — a ficha aberta há dias não desfaz um
          // enquadramento feito em outra aba
          const antes = ph.id ? product.images.find((i) => i.id === ph.id)?.enquadramento ?? null : null;
          const mudou = !mesmoEnquadramento(antes, ph.enquadramento ?? null);
          const enq = mudou ? { enquadramento: ph.enquadramento ?? null } : {};
          return ph.id
            ? { id: ph.id, color: ph.color ?? null, ...enq }
            : { url: ph.url, color: ph.color ?? null, ...enq };
        }),
        variantStocks: Object.entries(stocks)
          .filter(([id]) => !removedIds.includes(id))
          .map(([id, stock]) => {
            const v = product.variants.find((x) => x.id === id);
            // RN-050: só viaja o estoque que a pessoa DIGITOU. Mandar o número
            // carregado de todas desfazia a venda que entrou enquanto a ficha
            // estava aberta (trocou a foto, salvou, e a reserva da cliente
            // sumiu); e o de peça da Nuvemshop/Jueri nunca viaja. `visto` é o
            // número que a tela mostrava — a porta recusa se já mudou.
            const digitou = !v?.dono && v !== undefined && String(v.stock) !== stock;
            return {
              id,
              stock: digitou ? parseInt(stock) || 0 : undefined,
              visto: digitou ? v!.stock : undefined,
              sku: (vskus[id] ?? "").trim() || null,
              color: vcores[id] || undefined,
              ...precoPorVariacao.get(id),
            };
          }),
        addVariants: extras,
        removeVariantIds: removedIds,
      }),
    });
    setBusy(false);
    if (!res.ok) {
      // sem silêncio: se a API recusou (ex.: permissão), a pessoa fica sabendo
      const data = await res.json().catch(() => null);
      alert(avisoDaRecusa(res.status, data, "Não foi possível salvar. Tente novamente."));
      return;
    }
    // RN-050: variação removida que estava em pedido em aberto (pago não
    // trava) — a pessoa fica sabendo quais pedidos e o que muda neles
    if (removedIds.length) {
      const data = await res.json().catch(() => null);
      if (typeof data?.avisoDaRemocao === "string") alert(data.avisoDaRemocao);
    }
    onChanged();
  }

  async function separar(g: { nsProdutoId: string; variantIds: string[]; rotulo: string }) {
    if (
      !window.confirm(
        `Separar ${g.rotulo} em produto próprio?\n\nNa Nuvemshop essa cor já é outro produto. Ela sai desta peça ` +
          `e vai inteira (código de barras, estoque, histórico e pedidos) para um produto daqui ligado ao dela lá.` +
          (g.variantIds.length > 1 ? ` As ${g.variantIds.length} variações desse produto saem juntas.` : "") +
          `\n\nMudanças não salvas nesta ficha se perdem.`
      )
    )
      return;
    setBusy(true);
    const res = await fetch(`/api/products/${product.id}/separar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nsProdutoId: g.nsProdutoId }),
    });
    setBusy(false);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      alert(avisoDaRecusa(res.status, data, "Não foi possível separar. Tente de novo."));
      return;
    }
    alert(
      data?.criado
        ? `Pronto! ${g.rotulo} agora é o produto "${data.nome}". Confira o nome e as fotos dele.`
        : `Pronto! ${g.rotulo} foi para o produto "${data?.nome}", que já era o dela na Nuvemshop.`
    );
    onChanged();
  }

  async function toggleActive() {
    setBusy(true);
    const res = await fetch(`/api/products/${product.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !product.active }),
    });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      alert(avisoDaRecusa(res.status, data, "Não foi possível salvar. Tente novamente."));
      return;
    }
    onChanged();
  }

  async function removeProduct() {
    if (
      !window.confirm(
        `Remover "${product.name}" do catálogo? Os pedidos antigos ficam preservados.`
      )
    )
      return;
    setBusy(true);
    const res = await fetch(`/api/products/${product.id}`, { method: "DELETE" });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      alert(avisoDaRecusa(res.status, data, "Não foi possível excluir. Tente novamente."));
      return;
    }
    onChanged();
  }

  /**
   * A combinação cor · tamanho já está na grade (salva ou pendente)?
   * Serve tanto para o + quanto para o resgate no salvar.
   */
  function jaNaGrade(color: string, size: string) {
    return (
      product.variants.some(
        (v) => v.color === color && v.size === size && !removedIds.includes(v.id)
      ) || pendingAdds.some((v) => v.color === color && v.size === size)
    );
  }

  /**
   * Adiciona a variação escolhida. Antes, quando a combinação já existia ou
   * faltava cor/tamanho, o botão + não fazia NADA e não dizia nada — a pessoa
   * clicava, não via reação e achava que tinha adicionado.
   */
  function addPendingVariant() {
    if (!newVariant.color || !newVariant.size) {
      setAvisoGrade("Escolha a cor e o tamanho antes de adicionar.");
      return;
    }
    if (jaNaGrade(newVariant.color, newVariant.size)) {
      setAvisoGrade(
        `${newVariant.color} · ${newVariant.size} já está na grade — mude a quantidade na linha dela.`
      );
      return;
    }
    setPendingAdds((prev) => [
      ...prev,
      {
        color: newVariant.color,
        size: newVariant.size,
        stock: parseInt(newVariant.stock) || 0,
      },
    ]);
    setNovaMexida(false);
    setAvisoGrade("");
  }

  const input =
    "w-full rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-brand-400 transition";
  const label = "block text-xs font-medium text-gray-500 mb-1";

  // motivo do que está SALVO hoje (o que a cliente vê agora, não o rascunho)
  const oculto = motivoOculto(product, { esconderSemEstoque: ocultaSemEstoque });

  return (
    <Portal><div className="fixed inset-0 z-50 flex items-end md:items-center justify-center pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]">
      <div className="absolute inset-0 bg-black/30 animate-fade-in" onClick={onClose} />
      <div className="relative bg-white rounded-t-2xl md:rounded-2xl shadow-pop w-full md:max-w-3xl max-h-[calc(100dvh_-_var(--kb,0px)_-_1.5rem)] overflow-y-auto thin-scroll animate-fade-up p-6">
        <div className="flex items-start justify-between gap-2 mb-4">
          <div>
            <h3 className="font-semibold text-lg leading-tight">
              Editar produto
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {product.sku} · alterações aparecem na hora no catálogo geral
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {/* RN-121: a loja que cadastra um produto por cor copia o modelo */}
            {!semCores && product.variants.length > 0 && (
              <button
                type="button"
                onClick={() => setOutrasCores(true)}
                title="Criar este mesmo modelo em outras cores (um produto para cada cor)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 hover:border-brand-300 text-gray-600 text-xs font-medium px-2.5 py-1.5 transition"
              >
                <Copy className="size-3.5" />
                Outras cores
              </button>
            )}
            {etiquetas && product.variants.length > 0 && (
              <button
                type="button"
                onClick={() => setImprimindo(true)}
                title="Imprimir etiquetas de embalagem desta peça (todas as cores e tamanhos)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 hover:border-brand-300 text-gray-600 text-xs font-medium px-2.5 py-1.5 transition"
              >
                <Printer className="size-3.5" />
                Etiquetas
              </button>
            )}
            <button onClick={onClose} className="text-gray-400 p-1 shrink-0">
              <X className="size-5" />
            </button>
          </div>
        </div>
        {outrasCores && (
          <CriarOutrasCores
            produto={product}
            libraryColors={libraryColors}
            onClose={() => setOutrasCores(false)}
            onCriado={onChanged}
          />
        )}
        {imprimindo && (
          <ImprimirEtiquetas
            titulo={product.name}
            itens={product.variants
              .filter((v) => !removedIds.includes(v.id))
              .map((v) => ({
                variantId: v.id,
                rotulo: semCores ? v.size : `${v.color} · ${v.size}`,
                detalhe: v.barcode ?? undefined,
                // sugestão: uma etiqueta por peça em estoque (a lojista ajusta)
                quantidade: Math.max(0, v.stock),
              }))}
            onClose={() => setImprimindo(false)}
          />
        )}

        {/* A CLIENTE NÃO ESTÁ VENDO ESTA PEÇA — e por quê. Sem isto, a lojista
            só descobria abrindo o catálogo e procurando peça por peça. */}
        {oculto && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5">
            <p className="text-sm font-semibold text-amber-900">
              Esta peça não aparece no catálogo da cliente
            </p>
            <p className="text-xs text-amber-800 mt-0.5">{oculto.motivo}</p>
            <p className="text-xs text-amber-700 mt-1">
              <b>O que fazer:</b> {oculto.comoResolver}
            </p>
          </div>
        )}

        {/* `grid-cols-1` não é enfeite: sem ele a coluna do celular é "auto" e
            cresce até o MAIOR pedaço que não quebra linha (a caixa "sob
            encomenda", a linha de cor × tamanho) — a ficha inteira ficava mais
            larga que a tela e os campos saíam cortados à direita. */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-3">
            <div>
              <label className={label}>Nome</label>
              <input value={form.name} onChange={set("name")} className={input} />
            </div>
            <div>
              <label className={label}>Código do modelo</label>
              <input
                value={form.sku}
                onChange={set("sku")}
                className={input}
                placeholder="VES-021"
                title="Código do produto (o SKU de cada cor e tamanho fica na grade abaixo)"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Categoria</label>
                <input
                  value={form.category}
                  onChange={set("category")}
                  list="cat-list"
                  placeholder="Escolha ou crie"
                  className={input}
                />
              </div>
              <div>
                <label className={label}>Marca</label>
                <input
                  value={form.brand}
                  onChange={set("brand")}
                  list="brand-list"
                  placeholder="Escolha ou crie"
                  className={input}
                />
              </div>
            </div>
            <div>
              <label className={label}>Coleção</label>
              <input
                value={form.collection}
                onChange={set("collection")}
                list="collection-list"
                placeholder="Escolha ou crie"
                className={input}
              />
            </div>
            <datalist id="cat-list">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <datalist id="brand-list">
              {brands.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
            <datalist id="collection-list">
              {collections.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <div>
              <label className={label}>Descrição (aparece no catálogo)</label>
              <textarea
                value={form.description}
                onChange={set("description")}
                rows={3}
                className={input}
                placeholder="Ex.: Poliamida premium • Zero transparência • Toque macio"
              />
            </div>
            <div>
              <label className={label}>Composição (tecido, para a etiqueta)</label>
              <input
                value={form.composition}
                onChange={set("composition")}
                className={input}
                placeholder="Em branco usa a composição da categoria (Etiquetas → Modelos)"
              />
            </div>
            {/* RN-068: a exceção da escada — só quando ESTA peça difere da categoria */}
            <div>
              <label className={label}>Como chamar a unidade no catálogo (singular · plural)</label>
              <div className="grid grid-cols-2 gap-3">
                <input
                  value={form.unidadeSingular}
                  onChange={set("unidadeSingular")}
                  className={input}
                  maxLength={20}
                  placeholder="Em branco segue a categoria"
                />
                <input
                  value={form.unidadePlural}
                  onChange={set("unidadePlural")}
                  className={input}
                  maxLength={20}
                  placeholder="ex.: conjuntos"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={label}>Custo</label>
                <input value={form.costPrice} onChange={set("costPrice")} className={input} inputMode="decimal" />
              </div>
              <div>
                <label className={label}>Atacado{product.precoDono.atacado ? " 🔒" : ""}</label>
                <input
                  value={form.wholesalePrice}
                  onChange={set("wholesalePrice")}
                  className={input}
                  inputMode="decimal"
                  disabled={!!product.precoDono.atacado}
                  title={
                    product.precoDono.atacado
                      ? `Preço de atacado é ${product.precoDono.atacado === "JUERI" ? "do" : "da"} ${NOME_DO_DONO[product.precoDono.atacado]}: mude lá e sincronize.`
                      : undefined
                  }
                />
              </div>
              <div>
                <label className={label}>
                  Varejo{product.precoDono.varejo ? " 🔒" : ""}
                  {product.precoDono.espelhaVarejo && (
                    <span
                      className="ml-1 font-normal text-sky-700"
                      title={`O varejo salvo aqui vai para a ${NOME_DO_DONO[product.precoDono.espelhaVarejo]} sozinho.`}
                    >
                      · vai para a {NOME_DO_DONO[product.precoDono.espelhaVarejo]}
                    </span>
                  )}
                  {product.precoPendenteNuvemshop?.estado === "enviando" && (
                    <span className="ml-1 font-normal text-amber-700" title="A Nuvemshop ainda não confirmou o preço novo. O sistema tenta de novo sozinho.">
                      ⏳ enviando
                    </span>
                  )}
                  {product.precoPendenteNuvemshop?.estado === "falhou" && (
                    <span
                      className="ml-1 font-normal text-rose-700"
                      title={`${product.precoPendenteNuvemshop.motivo ?? "A Nuvemshop não aceitou o preço"}. Salvar o varejo de novo tenta outra vez.`}
                    >
                      ⚠️ não chegou na Nuvemshop
                    </span>
                  )}
                </label>
                <input
                  value={form.retailPrice}
                  onChange={set("retailPrice")}
                  className={input}
                  inputMode="decimal"
                  disabled={!!product.precoDono.varejo}
                  title={
                    product.precoDono.varejo
                      ? `Preço de varejo é ${product.precoDono.varejo === "JUERI" ? "do" : "da"} ${NOME_DO_DONO[product.precoDono.varejo]}: mude lá e sincronize.`
                      : undefined
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Qtd mínima atacado</label>
                <input value={form.minQuantity} onChange={set("minQuantity")} className={input} inputMode="numeric" />
              </div>
              <div>
                <label className={label}>Tags</label>
                <input value={form.tags} onChange={set("tags")} className={input} placeholder="lançamento, festa" />
              </div>
            </div>
            {/* RN-076: vende sob encomenda — a peça passa do estoque (fica
                negativo = a produzir). A categoria é o normal; aqui é a
                exceção. Peça do Jueri não aceita; a da Nuvemshop aceita, e
                lá vai zero enquanto ela estiver devendo. */}
            <div>
              <label className={label}>Vende sob encomenda (pode vender além do estoque)</label>
              {product.vinculada ? (
                <p className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-500">
                  Peça controlada pelo Jueri: o estoque é de lá, então ela não vende sob encomenda.
                </p>
              ) : (
                <>
                  <select
                    value={form.sobEncomenda}
                    onChange={(e) => setForm((f) => ({ ...f, sobEncomenda: e.target.value }))}
                    className={input}
                  >
                    <option value="">
                      Segue a categoria ({product.categoriaSobEncomenda ? "ligada: vende sob encomenda" : "desligada: para no estoque"})
                    </option>
                    <option value="sim">Sim — vende além do estoque (fica negativo = a produzir)</option>
                    <option value="nao">Não — a venda para no estoque</option>
                  </select>
                  <p className="mt-1 text-[11px] text-gray-400">
                    Só a gerência muda. A categoria inteira se liga em Categorias (ícone de tesoura).
                    {product.nuvemshopId || product.temVariacaoNaNuvemshop
                      ? " Peça da Nuvemshop: enquanto estiver devendo, a loja online recebe 0."
                      : ""}
                  </p>
                </>
              )}
            </div>
            <div>
              <label className={label}>Peso da peça (g) — para cotar frete</label>
              <input
                value={form.weightGrams}
                onChange={set("weightGrams")}
                className={input}
                inputMode="numeric"
                placeholder="Ex.: 250 (vazio = usa o padrão da loja)"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className={label}>Fotos do produto</label>
              <PhotoManager
                photos={photos}
                onChange={setPhotos}
                mediaLibrary={mediaLibrary}
                // capa por cor: as opções vêm da própria grade do produto
                colors={[
                  ...new Set(
                    [...product.variants.map((v) => v.color), ...pendingAdds.map((v) => v.color)]
                      .filter((c) => c && c !== "Único")
                  ),
                ]}
              />
            </div>

            <div>
              <label className={label}>Grade e estoque (cor · tamanho)</label>
              <PrecosPorTamanho
                product={product}
                tamanhos={tamanhosDaPeca}
                valores={precosTam}
                onChange={setPrecosTam}
                varejoDaPeca={form.retailPrice}
                atacadoDaPeca={form.wholesalePrice}
              />
              {product.variants.some((v) => v.dono) && (
                <p className="mb-1.5 text-[11px] text-sky-800 bg-sky-50 border border-sky-100 rounded-lg px-2 py-1.5">
                  🔒 O estoque das variações com cadeado é da{" "}
                  {NOME_DO_DONO[product.variants.find((v) => v.dono)!.dono!]}: ajuste lá e sincronize
                  em Configurações (ou na tela Estoque). Cor e tamanho novos também entram por lá.
                </p>
              )}
              <div className="max-h-64 overflow-y-auto thin-scroll rounded-xl border border-gray-100 divide-y divide-gray-50">
                {product.variants
                  .filter((v) => !removedIds.includes(v.id))
                  .map((v) => (
                    <div key={v.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5">
                      {semCores ? (
                        // loja sem cores mostra só o tamanho
                        <span className="text-xs font-medium flex-1 min-w-0 truncate">
                          {v.size}
                        </span>
                      ) : (
                        <>
                          <select
                            value={vcores[v.id] ?? v.color}
                            onChange={(e) =>
                              setVcores((c) => ({ ...c, [v.id]: e.target.value }))
                            }
                            title="Trocar a cor desta variação — o catálogo atualiza na hora"
                            className={`flex-1 min-w-[4.5rem] sm:min-w-[6.5rem] rounded-lg border px-1.5 py-1 text-xs font-medium outline-none focus:border-brand-400 ${
                              (vcores[v.id] ?? v.color) !== v.color
                                ? "border-amber-300 bg-amber-50 text-amber-900"
                                : "border-transparent bg-transparent hover:border-gray-200"
                            }`}
                          >
                            {/* a cor atual entra na lista mesmo se saiu da biblioteca */}
                            {(libraryColors.some((c) => c.name === v.color)
                              ? libraryColors.map((c) => c.name)
                              : [v.color, ...libraryColors.map((c) => c.name)]
                            ).map((nome) => (
                              <option key={nome} value={nome}>
                                {nome}
                              </option>
                            ))}
                          </select>
                          <span className="text-xs text-gray-500 shrink-0">· {v.size}</span>
                        </>
                      )}
                      <input
                        value={vskus[v.id] ?? ""}
                        onChange={(e) =>
                          setVskus((s) => ({ ...s, [v.id]: e.target.value }))
                        }
                        placeholder="SKU"
                        title="SKU da variação — usado pra vincular com a loja online (Nuvemshop)"
                        // Cabe o SKU inteiro ("DQM-MAR-PLUS"): o teto de 6rem mostrava
                        // só "DQM-" e a lojista não conferia o que digitou. Cresce o
                        // dobro da cor e tem mínimo próprio; a cor segue com o mínimo
                        // dela e, se não couber tudo, a linha quebra (flex-wrap) em
                        // vez de espremer um dos dois.
                        // No celular (a letra do campo é maior) o SKU ganha a linha de
                        // baixo inteira, e a cor fica com a de cima.
                        className="max-sm:order-last max-sm:basis-full sm:flex-[2] sm:min-w-[7rem] rounded-lg border border-gray-200 px-2 py-1 text-xs outline-none focus:border-brand-400"
                      />
                      {(v.precoProprio?.varejo || v.precoProprio?.atacado) && (
                        // RN-118: este tamanho tem preço próprio — é o que o
                        // catálogo cobra por ele, não o preço do modelo
                        // Vai numa linha SÓ DELE, embaixo: na mesma linha ele
                        // espremia a cor até sumir e, no celular, esticava a
                        // ficha para fora da tela.
                        <span className="order-last basis-full leading-none">
                        <span
                          data-testid="preco-proprio"
                          className="inline-block rounded-full bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-100 px-1.5 py-0.5 text-[10px] font-medium"
                          title="Preço próprio deste tamanho: é o que o catálogo cobra por ele, no lugar do preço do modelo"
                        >
                          {[
                            v.precoProprio?.varejo ? `varejo ${brl(v.precoProprio.varejo)}` : null,
                            v.precoProprio?.atacado ? `atacado ${brl(v.precoProprio.atacado)}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        </span>
                      )}
                      {etiquetas && v.barcode && (
                        // RN-059: o código que sai na etiqueta (só leitura; nunca muda)
                        <span
                          className="hidden sm:inline text-[10px] text-gray-400 tabular-nums shrink-0"
                          title="Código de barras da etiqueta de embalagem (gerado pelo sistema, não muda)"
                        >
                          {v.barcode}
                        </span>
                      )}
                      {v.dono ? (
                        // RN-050: peça vinculada — o número é da Nuvemshop/Jueri.
                        // Antes o campo aceitava, gravava aqui e a sync
                        // seguinte voltava por cima ("o sistema perdeu meu
                        // ajuste"). Agora ele nem abre; o caminho é lá.
                        <span
                          className="inline-flex items-center justify-end gap-1 text-xs tabular-nums text-gray-500"
                          title={DICA_DO_DONO[v.dono]}
                        >
                          <Lock className="size-3 text-gray-400" />
                          {v.stock}
                          <span className="rounded-full bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-100 px-1.5 py-0.5 text-[10px] font-medium">
                            {NOME_DO_DONO[v.dono]}
                          </span>
                          {v.envioPendente && (
                            // RN-053: a baixa desta peça ainda não foi
                            // confirmada lá — o número dos dois lados PODE
                            // estar diferente enquanto isso. O sistema tenta
                            // de novo sozinho.
                            <span
                              title="A baixa desta peça ainda não foi confirmada pela Nuvemshop, então o número dos dois lados pode estar diferente. O sistema tenta de novo sozinho; se o aviso ficar, o caso está na Central de Comunicação com o motivo."
                              className="rounded-full bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200 px-1.5 py-0.5 text-[10px] font-medium"
                            >
                              ⚠️ enviando
                            </span>
                          )}
                        </span>
                      ) : (
                        <input
                          value={stocks[v.id]}
                          onChange={(e) =>
                            setStocks((s) => ({
                              ...s,
                              [v.id]: e.target.value.replace(/\D/g, ""),
                            }))
                          }
                          inputMode="numeric"
                          className="w-14 rounded-lg border border-gray-200 px-2 py-1 text-xs text-right outline-none focus:border-brand-400"
                        />
                      )}
                      {v.dono && product.separaveis?.some((g) => g.variantIds.includes(v.id)) ? (
                        // RN-050: a cor já é de OUTRO produto na Nuvemshop (a
                        // sync a religou aqui pelo SKU). Remover não pega;
                        // SEPARAR move a variação inteira — código de barras,
                        // histórico, pedidos. Botão discreto de propósito: há
                        // loja que agrupa cores de produtos de lá de propósito
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => separar(product.separaveis!.find((g) => g.variantIds.includes(v.id))!)}
                          className="text-gray-300 hover:text-amber-600 transition p-0.5 disabled:opacity-40"
                          title="Esta cor já é outro produto na Nuvemshop — separar em produto próprio"
                          aria-label={`Separar ${v.color} ${v.size} em produto próprio`}
                        >
                          <Split className="size-3.5" />
                        </button>
                      ) : v.dono ? (
                        // grade de peça vinculada se mexe LÁ (RN-050): remover
                        // aqui "não pega" — a sync recria com o número de lá
                        <span className="w-[22px]" aria-hidden />
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setRemovedIds((prev) => [...prev, v.id])
                          }
                          className="text-gray-300 hover:text-rose-500 transition p-0.5"
                          title="Remover variação"
                          aria-label={`Remover ${v.color} ${v.size}`}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                {pendingAdds.map((v, i) => (
                  <div
                    key={`new-${i}`}
                    className="flex items-center gap-2 px-3 py-1.5 bg-emerald-50/60"
                  >
                    <span className="text-xs font-medium flex-1">
                      {semCores ? v.size : [v.color, v.size].filter(Boolean).join(" · ")}{" "}
                      <span className="text-emerald-600">(nova)</span>
                    </span>
                    <span className="text-xs tabular-nums">{v.stock}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAdds((prev) => prev.filter((_, j) => j !== i))
                      }
                      className="text-gray-300 hover:text-rose-500 p-0.5"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 mt-2">
                {/* loja sem cores: só o tamanho — a cor vira "Único" sozinha */}
                {!semCores && (
                  <select
                    value={newVariant.color}
                    onChange={(e) => {
                      setNewVariant((v) => ({ ...v, color: e.target.value }));
                      setNovaMexida(true);
                      setAvisoGrade("");
                    }}
                    className="flex-1 rounded-lg border border-gray-200 px-2 py-1.5 text-xs bg-white outline-none"
                  >
                    {libraryColors.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  value={newVariant.size}
                  onChange={(e) => {
                    setNewVariant((v) => ({ ...v, size: e.target.value }));
                    setNovaMexida(true);
                    setAvisoGrade("");
                  }}
                  className="w-20 rounded-lg border border-gray-200 px-2 py-1.5 text-xs bg-white outline-none"
                >
                  {librarySizes.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <input
                  value={newVariant.stock}
                  onChange={(e) => {
                    setNewVariant((v) => ({
                      ...v,
                      stock: e.target.value.replace(/\D/g, ""),
                    }));
                    setNovaMexida(true);
                    setAvisoGrade("");
                  }}
                  inputMode="numeric"
                  className="w-14 rounded-lg border border-gray-200 px-2 py-1.5 text-xs text-right outline-none"
                />
                <button
                  type="button"
                  onClick={addPendingVariant}
                  className={`rounded-lg text-white px-2.5 transition ${
                    novaMexida
                      ? "bg-emerald-600 hover:bg-emerald-700 animate-pulse"
                      : "bg-brand-600 hover:bg-brand-700"
                  }`}
                  title="Adicionar variação à grade"
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
              {/* o + já não some em silêncio: ou entra na grade, ou diz por quê */}
              {avisoGrade && (
                <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1 mt-1.5">
                  {avisoGrade}
                </p>
              )}
              {novaMexida && !avisoGrade && (
                <p className="text-[11px] text-emerald-700 bg-emerald-50 rounded-lg px-2 py-1 mt-1.5">
                  Falta clicar no <b>+</b> para {semCores ? "" : `${newVariant.color} · `}
                  {newVariant.size} entrar na grade.
                </p>
              )}
              <p className="text-[10px] text-gray-400 mt-1">
                Cores e tamanhos vêm da sua biblioteca em{" "}
                <a href="/configuracoes/catalogo" className="text-brand-600 underline">
                  Personalizar catálogo
                </a>
                . Pra trocar a cor de uma variação, use o seletor na linha dela —
                muda na hora no catálogo. Ajustes de estoque e trocas de cor ficam
                no histórico de movimentações.
              </p>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <button
                  type="button"
                  onClick={verHistorico}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-brand-600 transition"
                >
                  <History className="size-3.5" />
                  {histAberto ? "Ocultar histórico de estoque" : "Ver histórico de estoque"}
                </button>
                <button
                  type="button"
                  onClick={conferirCatalogo}
                  title="Pergunta ao sistema, com os dados de verdade, se a cliente está vendo esta peça"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-brand-600 transition"
                >
                  <Search className="size-3.5" />
                  {confAberto ? "Ocultar conferência" : "A cliente está vendo esta peça?"}
                </button>
              </div>

              {confAberto && (
                <div className="mt-2 rounded-xl border border-gray-100 bg-gray-50/60 p-2.5">
                  {confBusy ? (
                    <p className="flex items-center gap-1.5 text-xs text-gray-400 px-1 py-2">
                      <Loader2 className="size-3.5 animate-spin" /> Conferindo…
                    </p>
                  ) : !conf ? (
                    <p className="text-xs text-gray-400 px-1 py-2">
                      Não consegui conferir agora. Tente de novo em instantes.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {/* veredito do catálogo GERAL — o link do dia a dia */}
                      <p
                        className={`text-xs font-semibold ${
                          conf.catalogoGeral.aparece ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {conf.catalogoGeral.aparece
                          ? "✅ Aparece no catálogo geral da loja"
                          : "❌ NÃO aparece no catálogo geral da loja"}
                      </p>
                      {conf.lojaSuspensa && (
                        <p className="text-xs text-rose-700">
                          A loja está <b>suspensa</b> — o catálogo inteiro está fora do ar.
                        </p>
                      )}
                      {conf.catalogoGeral.motivo && (
                        <p className="text-xs text-gray-600">
                          {conf.catalogoGeral.motivo}{" "}
                          <b className="text-gray-800">{conf.catalogoGeral.comoResolver}</b>
                        </p>
                      )}

                      {/* cor por cor: o catálogo mostra um card por COR */}
                      {conf.cores.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {conf.cores.map((c) => (
                            <span
                              key={c.cor}
                              className={`text-[10px] rounded-full px-2 py-0.5 ${
                                c.aparece
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-gray-200 text-gray-500 line-through"
                              }`}
                              title={
                                c.aparece
                                  ? `${c.pecas} peça(s) — a cliente vê esta cor`
                                  : "A cliente NÃO vê esta cor"
                              }
                            >
                              {c.cor} · {c.pecas}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* O LINK IMPORTA: catálogo de campanha só tem as peças
                          escolhidas. Peça certa + link de campanha = cliente
                          sem ver, e não é defeito da peça. */}
                      {conf.campanhas.length > 0 && (
                        <div className="border-t border-gray-200 pt-2">
                          <p className="text-[11px] font-medium text-gray-500 mb-1">
                            Catálogos de campanha da loja
                          </p>
                          <ul className="space-y-0.5">
                            {conf.campanhas.map((c) => (
                              <li key={c.url} className="text-xs text-gray-600">
                                {c.inclui ? "✅" : "❌"} {c.nome}
                                {!c.inclui && (
                                  <span className="text-gray-400">
                                    {" "}
                                    — quem receber ESTE link não vê a peça
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {conf.catalogoGeral.aparece && (
                        <div className="border-t border-gray-200 pt-2 space-y-1.5">
                          {/* prova em um clique: abre a vitrine NA PEÇA */}
                          <a
                            href={conf.catalogoGeral.url}
                            target="_blank"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold px-3 py-1.5 transition"
                          >
                            Ver esta peça no catálogo
                          </a>
                          <p className="text-[11px] text-gray-500">
                            Esse link abre a vitrine <b>já com a peça na tela</b> — dá para
                            mandar ele direto para a cliente. Se ela continua sem achar
                            rolando o catálogo, use a <b>lupa</b> no topo da vitrine.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {histAberto && (
                <div className="mt-2 rounded-xl border border-gray-100 bg-gray-50/60 p-2.5">
                  {histBusy ? (
                    <p className="flex items-center gap-1.5 text-xs text-gray-400 px-1 py-2">
                      <Loader2 className="size-3.5 animate-spin" /> Carregando…
                    </p>
                  ) : !hist || hist.length === 0 ? (
                    <p className="text-xs text-gray-400 px-1 py-2">
                      Nenhuma movimentação registrada nesta peça ainda.
                    </p>
                  ) : (
                    <ul className="max-h-52 overflow-y-auto thin-scroll divide-y divide-gray-100">
                      {hist.map((m) => {
                        const sinal = m.type === "SAIDA" ? "−" : m.type === "ENTRADA" ? "+" : "±";
                        const cor =
                          m.type === "SAIDA"
                            ? "text-rose-600"
                            : m.type === "ENTRADA"
                            ? "text-emerald-600"
                            : "text-amber-600";
                        return (
                          <li key={m.id} className="flex items-start gap-2 py-1.5 px-1">
                            <span className={`text-xs font-bold tabular-nums shrink-0 ${cor}`}>
                              {sinal}
                              {m.quantity}
                            </span>
                            <span className="text-[11px] text-gray-600 flex-1 min-w-0 leading-snug">
                              <b className="text-gray-800">{m.variacao}</b> — {m.reason || "—"}
                            </span>
                            <span className="text-[10px] text-gray-400 shrink-0 tabular-nums">
                              {new Date(m.createdAt).toLocaleDateString("pt-BR", {
                                day: "2-digit",
                                month: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <p className="text-[10px] text-gray-400 mt-1.5 px-1 leading-snug">
                    Cada linha mostra o que mexeu no estoque: ajuste manual, venda,
                    reserva de orçamento ou sincronização da loja online (Nuvemshop/Jueri).
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mt-6">
          <button
            onClick={removeProduct}
            disabled={busy}
            className="rounded-xl border border-gray-200 text-gray-400 hover:border-rose-300 hover:text-rose-600 text-sm font-medium px-3 py-2.5 transition disabled:opacity-60"
            title="Remover produto"
          >
            <Trash2 className="size-4" />
          </button>
          <button
            onClick={toggleActive}
            disabled={busy}
            className={`rounded-xl text-sm font-medium px-4 py-2.5 transition disabled:opacity-60 ${
              product.active
                ? "border border-gray-200 text-gray-500 hover:border-amber-300 hover:text-amber-600"
                : "bg-emerald-600 hover:bg-emerald-700 text-white"
            }`}
          >
            {product.active ? "Desativar" : "Reativar"}
          </button>
          <button
            onClick={save}
            disabled={busy}
            className="flex-1 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium py-2.5 transition disabled:opacity-60"
          >
            {busy ? "Salvando..." : "Salvar alterações"}
          </button>
        </div>
      </div>
    </div></Portal>
  );
}

/**
 * Galeria de fotos do produto: sobe VÁRIAS de uma vez, remove uma a uma e
 * escolhe a capa (estrela → vira a primeira). A posição 0 é sempre a capa —
 * é ela que aparece na grade, no catálogo e na sacola.
 */
function PhotoManager({
  photos,
  onChange,
  max = 10,
  mediaLibrary = false,
  colors = [],
}: {
  photos: FotoDaFicha[];
  onChange: (p: FotoDaFicha[]) => void;
  max?: number;
  mediaLibrary?: boolean;
  /** cores da grade do produto — liga a etiqueta "capa por cor" nas fotos */
  colors?: string[];
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // RN-107: qual foto está aberta no editor de enquadramento (pela posição)
  const [enquadrando, setEnquadrando] = useState<number | null>(null);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    const room = Math.max(0, max - photos.length);
    const list = [...photos];
    for (const f of Array.from(files).slice(0, room)) {
      list.push({ url: await fileToDataUrl(f) });
    }
    onChange(list);
  }

  function addFromLibrary(dataUrl: string) {
    if (photos.length >= max) return;
    onChange([...photos, { url: dataUrl }]);
  }

  return (
    <div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
      <div className="grid grid-cols-4 gap-2">
        {photos.map((ph, i) => (
          <div
            key={ph.id ?? `nova-${i}-${ph.url.length}`}
            className="relative aspect-[3/4] rounded-xl overflow-hidden border border-gray-100 bg-gray-50"
          >
            {/* a miniatura é o card: obedece à janela (RN-107), como o catálogo */}
            <ImagemEnquadrada src={ph.url} enquadramento={ph.enquadramento ?? null} alt="" />
            {/* enquadrar: escolher a janela 3:4 que o card mostra */}
            <button
              type="button"
              title={ph.enquadramento ? "Enquadramento escolhido — ajustar" : "Enquadrar (escolher o que aparece no card)"}
              aria-label="Enquadrar foto"
              onClick={() => setEnquadrando(i)}
              // na coluna da direita, abaixo do X: a miniatura é estreita e no
              // meio do topo o botão caía embaixo do selo "CAPA" (prova no navegador)
              className={`absolute top-8 right-1 size-6 rounded-full flex items-center justify-center shadow transition ${
                ph.enquadramento ? "bg-brand-600 text-white" : "bg-white/90 text-gray-500 hover:text-brand-600"
              }`}
            >
              <Crop className="size-3.5" />
            </button>
            {i === 0 ? (
              <span className="absolute top-1 left-1 bg-brand-600 text-white text-[9px] font-bold rounded-full px-1.5 py-0.5">
                CAPA
              </span>
            ) : (
              <button
                type="button"
                title="Tornar esta a foto de capa"
                onClick={() =>
                  onChange([ph, ...photos.filter((_, j) => j !== i)])
                }
                className="absolute top-1 left-1 size-6 rounded-full bg-white/90 flex items-center justify-center text-amber-500 shadow hover:bg-white transition"
              >
                <Star className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              title="Remover foto"
              onClick={() => onChange(photos.filter((_, j) => j !== i))}
              className="absolute top-1 right-1 size-6 rounded-full bg-white/90 flex items-center justify-center text-gray-500 hover:text-rose-600 shadow transition"
            >
              <X className="size-3.5" />
            </button>
            {/* capa por cor: etiqueta qual COR esta foto mostra — o card
                daquela cor no catálogo usa esta foto */}
            {colors.length > 0 && (
              <select
                value={ph.color ?? ""}
                onChange={(e) =>
                  onChange(
                    photos.map((p2, j) =>
                      j === i ? { ...p2, color: e.target.value || null } : p2
                    )
                  )
                }
                title="Cor que esta foto mostra (capa por cor no catálogo)"
                className={`absolute bottom-1 left-1 right-1 rounded-lg border px-1 py-0.5 text-[10px] font-medium shadow outline-none transition ${
                  ph.color
                    ? "border-brand-300 bg-brand-50/95 text-brand-700"
                    : "border-gray-200 bg-white/90 text-gray-500"
                }`}
              >
                <option value="">Cor: —</option>
                {colors.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </div>
        ))}
        {photos.length < max && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="aspect-[3/4] rounded-xl border-2 border-dashed border-brand-200 hover:bg-brand-50 flex flex-col items-center justify-center gap-1 text-brand-600 transition"
          >
            <Upload className="size-4" />
            <span className="text-[10px] font-medium leading-tight text-center px-1">
              Adicionar fotos
            </span>
          </button>
        )}
        {mediaLibrary && photos.length < max && (
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="aspect-[3/4] rounded-xl border-2 border-dashed border-gray-200 hover:bg-gray-50 flex flex-col items-center justify-center gap-1 text-gray-500 transition"
          >
            <Images className="size-4" />
            <span className="text-[10px] font-medium leading-tight text-center px-1">
              Da biblioteca
            </span>
          </button>
        )}
      </div>
      {enquadrando !== null && photos[enquadrando] && (
        <EnquadrarFoto
          src={photos[enquadrando].url}
          enquadramento={photos[enquadrando].enquadramento ?? null}
          onFechar={() => setEnquadrando(null)}
          onSalvar={(e) => {
            onChange(photos.map((p2, j) => (j === enquadrando ? { ...p2, enquadramento: e } : p2)));
            setEnquadrando(null);
          }}
        />
      )}
      {pickerOpen && (
        <LibraryPicker
          onClose={() => setPickerOpen(false)}
          onPick={(dataUrl) => {
            addFromLibrary(dataUrl);
            setPickerOpen(false);
          }}
        />
      )}
      <p className="text-[10px] text-gray-400 mt-1.5 leading-snug">
        Até {max} fotos. A <b>capa</b> aparece na grade e no catálogo — toque na{" "}
        <Star className="inline size-3 text-amber-500 -mt-0.5" /> pra trocar. No
        catálogo, o cliente desliza pro lado pra ver todas. Ideal: 3:4
        (1200×1600px). Foto deitada ou com muito fundo? Toque na{" "}
        <Crop className="inline size-3 -mt-0.5" /> pra <b>enquadrar</b>: você escolhe
        o pedaço que aparece no card (a foto continua inteira na ficha).
        {colors.length > 0 && (
          <>
            {" "}
            <b>Capa por cor:</b> marque em cada foto a cor que ela mostra — o
            card daquela cor no catálogo usa a foto dela (sem marcar, vale a
            capa geral).
          </>
        )}
      </p>
    </div>
  );
}

/** Seletor da Biblioteca de imagens: escolhe uma foto guardada e devolve
 *  como data-URL, pronta pra entrar como foto nova do produto. */
function LibraryPicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (dataUrl: string) => void;
}) {
  const [assets, setAssets] = useState<{ id: string; name: string | null }[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [pegando, setPegando] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/media");
      const d = await res.json().catch(() => ({}));
      setAssets(res.ok ? d.assets ?? [] : []);
      setLoading(false);
    })();
  }, []);

  async function escolher(id: string) {
    setPegando(id);
    try {
      const res = await fetch(`/api/media/${id}/raw`);
      const blob = await res.blob();
      const dataUrl: string = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
      onPick(dataUrl);
    } catch {
      setPegando(null);
    }
  }

  return (
    <Portal>
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-black/40 animate-fade-in" onClick={onClose} />
        <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[80vh] flex flex-col animate-fade-in">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h3 className="text-sm font-bold text-ink flex items-center gap-1.5">
              <Images className="size-4 text-brand-600" />
              Biblioteca de imagens
            </h3>
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600">
              <X className="size-4" />
            </button>
          </div>
          <div className="p-4 overflow-y-auto thin-scroll">
            {loading ? (
              <p className="flex items-center gap-1.5 text-sm text-gray-400 py-8 justify-center">
                <Loader2 className="size-4 animate-spin" /> Carregando…
              </p>
            ) : !assets || assets.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8">
                Nenhuma imagem na biblioteca ainda. Suba fotos em{" "}
                <a href="/biblioteca" className="text-brand-600 underline">
                  Biblioteca de imagens
                </a>
                .
              </p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {assets.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => escolher(a.id)}
                    disabled={!!pegando}
                    className="relative aspect-square rounded-xl overflow-hidden border border-gray-100 hover:ring-2 hover:ring-brand-400 transition disabled:opacity-60"
                    title={a.name ?? "Escolher"}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/media/${a.id}/raw`}
                      alt={a.name ?? ""}
                      className="w-full h-full object-cover bg-gray-50"
                      loading="lazy"
                    />
                    {pegando === a.id && (
                      <span className="absolute inset-0 flex items-center justify-center bg-white/60">
                        <Loader2 className="size-4 animate-spin text-brand-600" />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </Portal>
  );
}

const PLACEHOLDER_IMAGES = [
  "/products/vestido-rosa.svg",
  "/products/vestido-vinho.svg",
  "/products/blusa-tricot.svg",
  "/products/calca-jeans.svg",
  "/products/conjunto-fitness.svg",
  "/products/conjunto-linho.svg",
  "/products/saia-midi.svg",
  "/products/cropped-basico.svg",
];

function NewProductModal({
  libraryColors,
  librarySizes,
  categories,
  collections,
  brands,
  mediaLibrary = false,
  semCores = false,
  onClose,
  onCreated,
}: {
  libraryColors: LibraryColor[];
  librarySizes: string[];
  categories: string[];
  collections: string[];
  brands: string[];
  mediaLibrary?: boolean;
  semCores?: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [photos, setPhotos] = useState<FotoDaFicha[]>([]);
  const [selColors, setSelColors] = useState<string[]>(
    libraryColors[0] ? [libraryColors[0].name] : []
  );
  const [selSizes, setSelSizes] = useState<string[]>(librarySizes.slice(0, 3));
  const [stockPerVariant, setStockPerVariant] = useState("5");

  const toggle = (list: string[], set: (v: string[]) => void, item: string) =>
    set(list.includes(item) ? list.filter((i) => i !== item) : [...list, item]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if ((!semCores && selColors.length === 0) || selSizes.length === 0) {
      setError(
        semCores
          ? "Selecione ao menos um tamanho."
          : "Selecione ao menos uma cor e um tamanho."
      );
      return;
    }
    setSaving(true);
    setError("");
    const fd = new FormData(e.currentTarget);
    const num = (name: string) =>
      parseFloat(String(fd.get(name) ?? "0").replace(",", ".")) || 0;

    const stock = parseInt(stockPerVariant) || 0;
    // loja sem cores: a grade nasce só por tamanho, com a cor fixa "Único"
    const variants = (semCores ? ["Único"] : selColors).flatMap((color) =>
      selSizes.map((size) => ({ color, size, stock }))
    );

    const res = await fetch("/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: fd.get("name"),
        sku: String(fd.get("sku") ?? "").trim() || undefined,
        category: fd.get("category"),
        brand: fd.get("brand") || undefined,
        collection: fd.get("collection") || undefined,
        description: fd.get("description") || undefined,
        videoUrl: fd.get("videoUrl") || undefined,
        costPrice: num("costPrice"),
        wholesalePrice: num("wholesalePrice"),
        retailPrice: num("retailPrice"),
        minQuantity: parseInt(String(fd.get("minQuantity"))) || 1,
        weightGrams: parseInt(String(fd.get("weightGrams"))) || undefined,
        tags: fd.get("tags") || undefined,
        images: photos.length
          ? photos.map((p) => ({ url: p.url, enquadramento: p.enquadramento ?? null }))
          : [PLACEHOLDER_IMAGES[0]],
        variants,
      }),
    });
    setSaving(false);
    if (res.ok) onCreated();
    else {
      const data = await res.json().catch(() => ({}));
      setError(avisoDaRecusa(res.status, data, "Erro ao salvar produto"));
    }
  }

  const input =
    "w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm outline-none focus:border-brand-400 transition";
  const label = "block text-sm font-medium mb-1.5";

  return (
    <Portal><div className="fixed inset-0 z-50 flex items-end md:items-center justify-center pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]">
      <div className="absolute inset-0 bg-black/30 animate-fade-in" onClick={onClose} />
      <form
        onSubmit={submit}
        className="relative bg-white rounded-t-2xl md:rounded-2xl shadow-pop w-full md:max-w-2xl max-h-[calc(100dvh_-_var(--kb,0px)_-_1.5rem)] overflow-y-auto thin-scroll p-6 animate-fade-up"
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="font-semibold text-lg">Novo produto</h3>
          <button type="button" onClick={onClose} className="text-gray-400 p-1">
            <X className="size-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-4">
            <div>
              <label className={label}>Nome *</label>
              <input name="name" required className={input} placeholder="Vestido midi alfaiataria" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Código do modelo</label>
                <input name="sku" className={input} placeholder="VES-021 (opcional)" />
                <p className="mt-1 text-[11px] text-gray-400">
                  Em branco, o sistema cria pelo nome. O SKU de cada cor e tamanho
                  fica na grade, depois de salvar.
                </p>
              </div>
              <div>
                <label className={label}>Categoria *</label>
                <input
                  name="category"
                  required
                  list="new-cat-list"
                  className={input}
                  placeholder="Escolha ou crie"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Marca</label>
                <input
                  name="brand"
                  list="new-brand-list"
                  className={input}
                  placeholder="Escolha ou crie"
                />
              </div>
              <div>
                <label className={label}>Coleção</label>
                <input
                  name="collection"
                  list="new-collection-list"
                  className={input}
                  placeholder="Escolha ou crie"
                />
              </div>
            </div>
            <datalist id="new-cat-list">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <datalist id="new-brand-list">
              {brands.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
            <datalist id="new-collection-list">
              {collections.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <div>
              <label className={label}>Descrição</label>
              <textarea name="description" rows={2} className={input} />
            </div>
            <div>
              <label className={label}>Vídeo (URL, opcional)</label>
              <input name="videoUrl" className={input} placeholder="https://..." />
            </div>
            <div>
              <label className={label}>Tags (separadas por vírgula)</label>
              <input name="tags" className={input} placeholder="lançamento, festa" />
            </div>
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={label}>Custo</label>
                <input name="costPrice" className={input} placeholder="0,00" inputMode="decimal" />
              </div>
              <div>
                <label className={label}>Atacado</label>
                <input name="wholesalePrice" className={input} placeholder="0,00" inputMode="decimal" />
              </div>
              <div>
                <label className={label}>Varejo *</label>
                <input name="retailPrice" required className={input} placeholder="0,00" inputMode="decimal" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Qtd mínima atacado</label>
                <input name="minQuantity" defaultValue="1" className={input} inputMode="numeric" />
              </div>
              <div>
                <label className={label}>Peso da peça (g)</label>
                <input name="weightGrams" className={input} inputMode="numeric" placeholder="Ex.: 250" />
              </div>
            </div>
            {/* loja sem cores (semijoias): a grade é só por tamanho */}
            {!semCores && (
            <div>
              <label className={label}>Cores (grade) *</label>
              {/* a tela abria com UMA cor marcada e nada dizia que dá para
                  marcar várias — o dono achou que só nascia uma cor por
                  produto (03/11/2026) */}
              <p className="text-xs text-gray-500 mb-1.5">
                Toque em todas as cores da grade — cada toque marca ou desmarca.{" "}
                <span className="font-medium text-gray-700">{selColors.length} marcada{selColors.length === 1 ? "" : "s"}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {libraryColors.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => toggle(selColors, setSelColors, c.name)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium transition border ${
                      selColors.includes(c.name)
                        ? "bg-brand-600 text-white border-brand-600"
                        : "bg-white text-gray-600 border-gray-200 hover:border-brand-300"
                    }`}
                  >
                    <span
                      className="size-3 rounded-full border border-black/10"
                      style={{ background: c.hex }}
                    />
                    {c.name}
                  </button>
                ))}
                <a
                  href="/configuracoes/catalogo"
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium text-brand-600 border border-dashed border-brand-300 hover:bg-brand-50 transition"
                >
                  <Palette className="size-3" />
                  criar cor
                </a>
              </div>
            </div>
            )}
            <div>
              <label className={label}>Tamanhos *</label>
              <p className="text-xs text-gray-500 mb-1.5">
                Toque em todos os tamanhos da grade.{" "}
                <span className="font-medium text-gray-700">{selSizes.length} marcado{selSizes.length === 1 ? "" : "s"}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {librarySizes.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggle(selSizes, setSelSizes, s)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition border ${
                      selSizes.includes(s)
                        ? "bg-brand-600 text-white border-brand-600"
                        : "bg-white text-gray-600 border-gray-200 hover:border-brand-300"
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={label}>Estoque por variação</label>
              <input
                value={stockPerVariant}
                onChange={(e) => setStockPerVariant(e.target.value.replace(/\D/g, ""))}
                className={input}
                inputMode="numeric"
              />
              <p className="text-xs text-gray-500 mt-1.5">
                {(() => {
                  const cores = semCores ? 1 : selColors.length;
                  const n = cores * selSizes.length;
                  if (n === 0) return "Marque as cores e os tamanhos para montar a grade.";
                  return `O produto nasce com ${n} variaç${n === 1 ? "ão" : "ões"}${
                    semCores ? "" : ` (${cores} cor${cores === 1 ? "" : "es"} × ${selSizes.length} tamanho${selSizes.length === 1 ? "" : "s"})`
                  }, cada uma com este estoque. Dá para ajustar depois na ficha.`;
                })()}
              </p>
            </div>
            <div>
              <label className={label}>Fotos</label>
              <PhotoManager photos={photos} onChange={setPhotos} mediaLibrary={mediaLibrary} />
              {photos.length === 0 && (
                <p className="text-[10px] text-gray-400 mt-1">
                  Sem foto? Tudo bem — o produto nasce com uma ilustração
                  provisória e você troca depois.
                </p>
              )}
            </div>
          </div>
        </div>

        {error && (
          <p className="text-sm text-rose-600 bg-rose-50 rounded-lg px-3 py-2 mt-4">
            {error}
          </p>
        )}
        <button
          disabled={saving}
          className="mt-5 w-full rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-medium py-2.5 text-sm transition disabled:opacity-60"
        >
          {saving ? "Salvando..." : "Cadastrar produto"}
        </button>
      </form>
    </div></Portal>
  );
}


/** "89.9" → "89,90": o preço como a pessoa o digita (o leitor é o `numeroBR`) */
const textoDoPreco = (v: number) => v.toFixed(2).replace(".", ",");

/**
 * RN-118 · PREÇO DIFERENTE POR TAMANHO, digitado na ficha.
 *
 * A lojista pensa "o Plus custa R$ 89,90", não "o Plus preto custa, o Plus
 * branco custa": é UM campo por tamanho (varejo e atacado), que vale para
 * todas as cores dele. Em branco, o tamanho segue o preço da peça — é o caso
 * de quase toda peça, então a seção nasce fechada e só abre sozinha quando
 * já existe preço próprio (o catálogo cobra esse número, e escondê-lo era o
 * achado da revisão da etapa 2).
 *  - peça do Jueri: os preços são de lá, a seção não aparece;
 *  - tamanho ligado à Nuvemshop: o VAREJO digitado aqui vai para lá (RN-057).
 */
function PrecosPorTamanho({
  product,
  tamanhos,
  valores,
  onChange,
  varejoDaPeca,
  atacadoDaPeca,
}: {
  product: ProductItem;
  tamanhos: ReturnType<typeof tamanhosDaFicha>;
  valores: Record<string, { varejo: string; atacado: string }>;
  onChange: (v: Record<string, { varejo: string; atacado: string }>) => void;
  varejoDaPeca: string;
  atacadoDaPeca: string;
}) {
  const temProprio = tamanhos.some((t) => t.varejo || t.atacado || t.varejoVaria || t.atacadoVaria);
  const [aberto, setAberto] = useState(temProprio);
  // os dois preços do Jueri são de lá (RN-056): nada a digitar aqui
  if (product.precoDono.varejo || product.precoDono.atacado) return null;
  // com um tamanho só não há "por tamanho" — salvo se já existe preço próprio
  if (tamanhos.length < 2 && !temProprio) return null;
  const campo =
    "w-full rounded-lg border border-gray-200 px-2 py-1 text-xs text-right tabular-nums outline-none focus:border-brand-400";
  const mudar = (size: string, lado: "varejo" | "atacado", texto: string) =>
    onChange({ ...valores, [size]: { ...(valores[size] ?? { varejo: "", atacado: "" }), [lado]: texto } });
  return (
    <div data-testid="aviso-preco-por-tamanho" className="mb-1.5 rounded-lg border border-violet-100 bg-violet-50/60">
      <button
        type="button"
        onClick={() => setAberto((a) => !a)}
        aria-expanded={aberto}
        className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-medium text-violet-900"
      >
        <span>
          💲 Preço diferente por tamanho
          {temProprio && <span className="font-normal"> · em uso (é o que o catálogo e os pedidos cobram)</span>}
        </span>
        <span aria-hidden>{aberto ? "−" : "+"}</span>
      </button>
      {aberto && (
        <div className="px-2 pb-2">
          <p className="text-[11px] text-violet-900/80 mb-1.5">
            Em branco, o tamanho segue o preço da peça. O que você digitar vale para todas as cores daquele tamanho.
            {product.precoDono.espelhaVarejo &&
              ` O varejo do tamanho ligado à ${NOME_DO_DONO[product.precoDono.espelhaVarejo]} vai para lá sozinho.`}
          </p>
          <div className="grid grid-cols-[1fr_5.5rem_5.5rem] gap-x-2 gap-y-1 items-center">
            <span className="text-[10px] text-gray-500">Tamanho</span>
            <span className="text-[10px] text-gray-500 text-right">Varejo (R$)</span>
            <span className="text-[10px] text-gray-500 text-right">Atacado (R$)</span>
            {tamanhos.map((t) => (
              <Fragment key={t.size}>
                <span className="text-xs font-medium truncate" title={t.size}>
                  {t.size}
                </span>
                <input
                  value={valores[t.size]?.varejo ?? ""}
                  onChange={(e) => mudar(t.size, "varejo", e.target.value)}
                  inputMode="decimal"
                  placeholder={t.varejoVaria ? "varia por cor" : varejoDaPeca || "0,00"}
                  aria-label={`Varejo do tamanho ${t.size}`}
                  className={campo}
                />
                <input
                  value={valores[t.size]?.atacado ?? ""}
                  onChange={(e) => mudar(t.size, "atacado", e.target.value)}
                  inputMode="decimal"
                  placeholder={t.atacadoVaria ? "varia por cor" : atacadoDaPeca || "0,00"}
                  aria-label={`Atacado do tamanho ${t.size}`}
                  className={campo}
                />
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
