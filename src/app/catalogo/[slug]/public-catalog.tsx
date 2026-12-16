"use client";

/* eslint-disable @next/next/no-img-element */

/**
 * Catálogo público — mesmo layout do catálogo "toque leve":
 * topbar com sacola, barra de modelos fixa com scroll-spy, cards por cor
 * com swatch, sheet de produto com quantidade por tamanho, sacola agrupada
 * com pedido mínimo (barra de progresso), dados do cliente e envio do
 * pedido completo pelo WhatsApp.
 *
 * Tudo vem do CRM: a loja edita produtos, fotos, cores, tamanhos, preços
 * e estoque na tela Produtos e o catálogo reflete na hora.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTravarFundo } from "@/components/travar-fundo";
import {
  Montserrat,
  Inter,
  Poppins,
  Playfair_Display,
  Lora,
} from "next/font/google";
import { makeSwatch } from "@/lib/color";
import { temaDoCatalogo } from "@/lib/catalogo/tema";
import { faltaParaOMinimo } from "@/lib/catalogo/tabelas-de-preco";
import { precoDoCard, precoNoCard, valorDaLinha } from "@/lib/preco-por-tamanho";
import { contar, UNIDADE_PADRAO, type Unidade } from "@/lib/catalogo/unidade";
import { CAMPOS_DO_PEDIDO, type ConfigCampo } from "@/lib/catalogo/campos-do-pedido";
import {
  guardarPendente,
  protocoloDaSacola,
  registrarComInsistencia,
  reenviarPendentes,
  sacolaJaEnviada,
  marcarRegistrado,
} from "@/lib/catalogo/envio-pedido";
import { celularSemONove, mascaraTelefoneBR } from "@/lib/format";
import { imagemDaCor, ordenarFotosDaCor } from "@/lib/capa-por-cor";
import { ImagemEnquadrada } from "@/components/imagem-enquadrada";
import type { Enquadramento } from "@/lib/enquadramento";
import {
  agruparPorTipo,
  chaveDeCategoria,
  descricaoDaCategoria,
  sortCategories,
} from "@/lib/categories";
import { cardsDaPeca, rotulosCanonicos } from "@/lib/catalogo/secoes";
import { procurarPecas } from "@/lib/catalogo/procurar-peca";
import {
  CatalogTracker,
  getConsent,
  setConsent,
} from "@/lib/tracking/client";
import { lembrarOrigem } from "@/lib/catalogo/origem";
import {
  ajustarTamanhoNaSacola,
  avisoDoMinimoSemEstoque,
  eventoDoAjuste,
  limitarQuantidade,
  limitarSacola,
} from "@/lib/catalogo/teto-do-estoque";
import { LinhaDeTamanho } from "./linha-de-tamanho";

const montserrat = Montserrat({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
const playfair = Playfair_Display({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"] });
const lora = Lora({ subsets: ["latin"], weight: ["400", "500", "600", "700"] });

const FONT_CLASS: Record<string, string> = {
  montserrat: montserrat.className,
  inter: inter.className,
  poppins: poppins.className,
  playfair: playfair.className,
  lora: lora.className,
};

export type CatalogIdentity = {
  logoUrl: string | null;
  primary: string;
  secondary: string;
  bg: string;
  font: string;
};

export type CatalogProduct = {
  id: string;
  name: string;
  sku: string;
  category: string;
  collection: string | null;
  description: string | null;
  retailPrice: number;
  // preço que ESTA loja escolheu exibir (varejo ou atacado)
  precoCatalogo?: number;
  wholesalePrice: number;
  // catálogo de campanha: preço cheio original (aparece riscado)
  originalRetailPrice?: number | null;
  minQuantity: number;
  tags: string | null;
  // como chamar a unidade DESTA peça (RN-068): "peça", "conjunto", "kit" —
  // já resolvida no servidor pela escada peça > categoria > loja
  unidade: Unidade;
  // cada foto pode vir etiquetada com a cor que mostra (capa por cor):
  // o card da Avelã usa a foto avelã; sem etiqueta, cai na capa geral
  // `enquadramento` (RN-107): a janela 3:4 que o card mostra desta foto —
  // a loja escolheu; nula, o corte de sempre (topo, centrado)
  images: { url: string; color: string | null; enquadramento?: Enquadramento | null }[];
  // `disponivel` = QUANTAS há daquela cor × tamanho (RN-067): a quantidade
  // da vitrine para nesse teto. "Tem/não tem" é derivado daqui, uma vez só
  // (dois campos para o mesmo fato desencontram — achado da revisão)
  // `preco`/`precoCheio`/`atacado` (RN-118): o preço PRÓPRIO do tamanho
  // nesta visita, já decidido no servidor — só vêm quando diferem do modelo
  variants: {
    color: string;
    size: string;
    disponivel: number;
    preco?: number;
    precoCheio?: number;
    atacado?: number;
  }[];
};

/* nome da cor → bolinha do catálogo: a cor cadastrada pela LOJA manda.
   A regra vive em lib/color.ts (comparada sem acento e sem maiúscula). */

/**
 * Preço da vitrine: a loja escolhe em Personalizar catálogo se o catálogo
 * mostra varejo ou atacado. O servidor já manda o valor decidido em
 * `precoCatalogo` — aqui só honramos (com o varejo como rede de segurança
 * pra catálogos antigos em cache).
 */
const precoDe = (p: { precoCatalogo?: number; retailPrice: number }) =>
  p.precoCatalogo ?? p.retailPrice;

const fmt = (n: number) =>
  "R$ " + n.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/* card = produto × cor (como no exemplo, 1 card por cor) */
type CardItem = {
  key: string;
  product: CatalogProduct;
  color: string;
  sizes: {
    size: string;
    available: boolean;
    disponivel: number;
    preco?: number;
    precoCheio?: number;
    atacado?: number;
  }[];
};

/*
 * PREÇO POR TAMANHO (RN-118). O card é produto × cor, e cada tamanho pode ter
 * o preço dele. Três contas, todas da lib pura (a porta do pedido refaz tudo
 * no servidor, RN-009):
 *  - quanto custa UM tamanho;
 *  - quanto vale a linha da sacola (cada tamanho pelo preço dele);
 *  - o que o card anuncia ("a partir de" o menor disponível, quando variam).
 */
const precoDoTam = (card: CardItem, size: string) =>
  precoNoCard(precoDe(card.product), card.sizes, size);
const valorDoCard = (card: CardItem, sizes: Record<string, number>) =>
  valorDaLinha(precoDe(card.product), card.sizes, sizes);
const anuncioDoCard = (card: CardItem) =>
  precoDoCard(precoDe(card.product), card.sizes, card.product.originalRetailPrice);

type Cart = Record<string, Record<string, number>>; // key -> size -> qty
type EventoDaVitrine = Parameters<CatalogTracker["track"]>[0];
const sum = (o: Record<string, number>) =>
  Object.values(o).reduce((a, b) => a + b, 0);

const WaIcon = ({ className = "" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
    <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm5.8 14.18c-.24.68-1.42 1.3-1.95 1.34-.5.05-1.13.07-1.83-.11-.42-.13-.96-.31-1.66-.61-2.92-1.26-4.82-4.2-4.97-4.4-.14-.2-1.19-1.58-1.19-3.01 0-1.43.75-2.13 1.02-2.42a1.06 1.06 0 0 1 .77-.36c.19 0 .39 0 .55.01.18.01.42-.07.65.5.24.58.82 2.01.89 2.16.07.14.12.31.02.5-.09.2-.14.31-.28.48-.14.16-.29.37-.42.49-.14.14-.28.29-.12.57.16.28.71 1.17 1.53 1.9 1.05.94 1.94 1.23 2.22 1.37.28.14.44.12.6-.07.16-.2.69-.8.87-1.08.18-.28.36-.23.6-.14.24.09 1.55.73 1.81.87.27.14.45.2.51.31.07.12.07.65-.17 1.32Z" />
  </svg>
);

/**
 * Carrossel de fotos da ficha do produto: desliza pro lado (gesto no celular,
 * setas no computador), com contador e bolinhas. Uma foto só = imagem simples.
 * Na FICHA a peça aparece INTEIRA (object-contain num quadro 3:4): a grade usa
 * o corte que preenche, mas quem abriu quer ver a peça completa — sobras de
 * proporção viram faixas na cor de fundo do tema. O quadro é 3:4 de verdade
 * também no computador: a largura acompanha o teto de altura (72dvh) para o
 * quadro nunca "achatar" e cortar a foto.
 */
function PhotoCarousel({
  images,
  alt,
  soft,
  line,
  primary,
  onView,
}: {
  images: string[];
  alt: string;
  soft: string;
  line: string;
  primary: string;
  onView: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);

  // 72dvh de altura máxima ⇒ largura máxima = 72dvh × 3/4 (quadro 3:4 íntegro)
  const frameW = "min(100%, calc(72dvh * 3 / 4))";
  const imgStyle: React.CSSProperties = {
    aspectRatio: "3/4",
    objectFit: "contain",
    background: soft,
  };

  if (images.length <= 1) {
    return (
      <img
        onClick={onView}
        src={images[0]}
        alt={alt}
        className="block mx-auto w-full rounded-[14px] border"
        style={{ ...imgStyle, maxWidth: frameW, borderColor: line }}
      />
    );
  }

  const go = (i: number) => {
    const el = trackRef.current;
    if (!el) return;
    const clamped = Math.min(images.length - 1, Math.max(0, i));
    el.scrollTo({ left: clamped * el.clientWidth, behavior: "smooth" });
  };

  return (
    <div className="relative mx-auto" style={{ maxWidth: frameW }}>
      <div
        ref={trackRef}
        onScroll={() => {
          const el = trackRef.current;
          if (!el) return;
          const i = Math.min(
            images.length - 1,
            Math.max(0, Math.round(el.scrollLeft / el.clientWidth))
          );
          if (i !== idx) setIdx(i);
        }}
        className="flex overflow-x-auto snap-x snap-mandatory no-scrollbar rounded-[14px] border"
        style={{ borderColor: line, background: soft }}
      >
        {images.map((src, i) => (
          <img
            key={`${i}-${src.slice(-24)}`}
            onClick={onView}
            src={src}
            alt={`${alt} — foto ${i + 1}`}
            loading={i === 0 ? "eager" : "lazy"}
            className="w-full shrink-0 snap-center"
            style={imgStyle}
          />
        ))}
      </div>

      {/* setas — só no computador; no celular o gesto de deslizar resolve */}
      <button
        type="button"
        aria-label="Foto anterior"
        onClick={() => go(idx - 1)}
        className="hidden sm:flex absolute left-2.5 top-1/2 -translate-y-1/2 size-9 rounded-full items-center justify-center text-xl font-bold bg-white/90 shadow-md transition"
        style={{ color: primary, opacity: idx === 0 ? 0 : 1, pointerEvents: idx === 0 ? "none" : "auto" }}
      >
        ‹
      </button>
      <button
        type="button"
        aria-label="Próxima foto"
        onClick={() => go(idx + 1)}
        className="hidden sm:flex absolute right-2.5 top-1/2 -translate-y-1/2 size-9 rounded-full items-center justify-center text-xl font-bold bg-white/90 shadow-md transition"
        style={{
          color: primary,
          opacity: idx === images.length - 1 ? 0 : 1,
          pointerEvents: idx === images.length - 1 ? "none" : "auto",
        }}
      >
        ›
      </button>

      <span className="absolute top-2.5 right-2.5 rounded-full bg-black/50 text-white text-[11px] font-semibold px-2 py-0.5 tabular-nums">
        {idx + 1}/{images.length}
      </span>

      <div className="absolute bottom-2.5 inset-x-0 flex justify-center gap-1.5">
        {images.map((_, i) => (
          <button
            key={i}
            type="button"
            aria-label={`Ir para a foto ${i + 1}`}
            onClick={() => go(i)}
            className="size-2 rounded-full transition"
            style={{
              background: i === idx ? "#fff" : "rgba(255,255,255,.55)",
              boxShadow: "0 0 4px rgba(0,0,0,.45)",
              transform: i === idx ? "scale(1.25)" : "scale(1)",
            }}
          />
        ))}
      </div>
    </div>
  );
}

const BagIcon = ({ className = "" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" className={className}>
    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
    <path d="M3 6h18" />
    <path d="M16 10a4 4 0 0 1-8 0" />
  </svg>
);

export function PublicCatalog({
  storeSlug,
  storeName,
  tagline,
  whatsapp,
  minOrder,
  minOrderMode,
  minOrderValue,
  formFields = [],
  products,
  categoryOrder = [],
  categoryDescriptions = {},
  categoryTypes = {},
  promo = null,
  condicoes = null,
  tabela = null,
  identity,
  logoSize = "normal",
  customColors,
  tracking,
  hideSoldOut = false,
  hideColors = false,
  unidadeDaLoja = UNIDADE_PADRAO,
}: {
  storeSlug: string;
  storeName: string;
  tagline: string | null;
  whatsapp: string | null;
  minOrder: number;
  minOrderMode: "NONE" | "PECAS" | "VALOR";
  minOrderValue: number;
  /** campos extras do pedido, escolhidos pela loja (RN-027); vazio = só nome/telefone */
  formFields?: ConfigCampo[];
  products: CatalogProduct[];
  categoryOrder?: string[];
  /** texto escrito pela lojista para cada categoria (Produtos → Categorias) */
  categoryDescriptions?: Record<string, string>;
  /** guarda-chuva de cada categoria ("Regata Alça" → "Blusas") */
  categoryTypes?: Record<string, string>;
  /**
   * A palavra da LOJA para a unidade (RN-068). É a que vale nos textos sobre
   * o PEDIDO INTEIRO (mínimo da sacola), porque a sacola mistura categorias —
   * cada peça carrega a própria em `unidade`.
   */
  unidadeDaLoja?: Unidade;
  // catálogo de campanha: nome + % de desconto (preços já vêm com desconto)
  promo?: { name: string; slug: string; discount: number } | null;
  /**
   * CONDIÇÃO PRÓPRIA DO LINK DE CAMPANHA (RN-040): a loja edita o desconto e
   * o pedido mínimo do `?ref=` sem NUNCA mexer no endereço, que já foi
   * divulgado. Viaja junto do pedido para o servidor reconferir — a vitrine
   * mostra, o servidor decide (RN-009).
   */
  condicoes?: { slug: string; name: string; discount: number } | null;
  /**
   * TABELA DE PREÇO deste endereço (recurso gated). Null = catálogo normal
   * da loja: nada muda, nem preço nem trava de quantidade.
   */
  tabela?: { code: string; name: string; mode: "VAREJO" | "ATACADO" } | null;
  identity: CatalogIdentity;
  logoSize?: "normal" | "grande";
  customColors: { name: string; hex: string }[];
  tracking: Record<string, string | null>;
  /** chavinha da loja: esconder também o CARD da cor esgotada (não só o produto) */
  hideSoldOut?: boolean;
  /** loja SEM variação de cor (semijoias): esconde bolinha e nome da cor */
  hideColors?: boolean;
}) {
  // Tema 100% personalizável pelo lojista: 3 cores base + derivadas
  // as cores derivadas moram na lib (RN-094): o catálogo em PDF é o print
  // desta tela e usa as MESMAS — trocar a cor da loja muda as duas juntas
  const T = temaDoCatalogo(identity);
  const swatch = makeSwatch(customColors);
  const fontClass = FONT_CLASS[identity.font] ?? FONT_CLASS.montserrat;

  // a ordem das categorias (menu e seções) é escolhida pelo lojista em
  // Personalizar catálogo; as que ficarem fora da lista vão para o fim
  // nomes byte-diferentes que renderizam IGUAIS (ç decomposto do iOS/Nuvemshop,
  // espaço no fim, NBSP) viravam duas seções e duas abas gêmeas — junta pela
  // chave normalizada e exibe a primeira grafia vista (limpa)
  const rotuloCanonico = useMemo(() => rotulosCanonicos(products), [products]);
  const categoriasBrutas = useMemo(
    () => sortCategories([...rotuloCanonico.values()], categoryOrder),
    [rotuloCanonico, categoryOrder]
  );

  // TIPO DE PEÇA: o guarda-chuva das categorias. Lista vazia quando a loja não
  // usa o recurso — aí o catálogo fica exatamente como era, com uma barra só.
  const grupos = useMemo(
    () => agruparPorTipo(categoriasBrutas, categoryTypes),
    [categoriasBrutas, categoryTypes]
  );

  /**
   * AS SEÇÕES SEGUEM OS TIPOS — senão a barra de cima mente.
   *
   * A aba "Conjuntos de short" juntava as categorias de short numa lista só,
   * mas a PÁGINA continuava na ordem crua das categorias. Resultado real
   * (Toque Leve): um short, depois legging, depois blusa, depois o OUTRO
   * short. Quem tocava em "Conjuntos de short" caía no primeiro, rolava,
   * via legging e concluía que o short não estava no catálogo — sendo que
   * ele estava, enterrado lá embaixo, depois de outros tipos.
   *
   * Agora a página é desenhada na MESMA ordem da barra: tudo de um tipo
   * junto, e "Outros" (categoria sem guarda-chuva) por último. Loja que não
   * usa tipos não muda nada — `agruparPorTipo` devolve lista vazia.
   */
  const categories = useMemo(
    () => (grupos.length ? grupos.flatMap((g) => g.categorias) : categoriasBrutas),
    [grupos, categoriasBrutas]
  );

  const cardsByCategory = useMemo(() => {
    const map = new Map<string, CardItem[]>();
    for (const cat of categories) map.set(cat, []);
    // um card por COR, com a chavinha "esconder sem estoque" valendo por cor:
    // a régua mora na lib (RN-094) e o catálogo em PDF usa a MESMA — senão o
    // papel mostraria peça que o site não mostra
    for (const p of products) {
      for (const card of cardsDaPeca(p, hideSoldOut)) {
        // a seção da peça é a canônica — sem isso a variante byte-diferente
        // não achava a própria seção
        map.get(rotuloCanonico.get(chaveDeCategoria(p.category)) ?? p.category)?.push(card);
      }
    }
    return map;
  }, [products, categories, hideSoldOut, rotuloCanonico]);

  const allCards = useMemo(
    () => [...cardsByCategory.values()].flat(),
    [cardsByCategory]
  );
  // quantas há de cada card × tamanho HOJE (RN-067); undefined = não está
  // mais na vitrine (produto saiu, cor sumiu, tamanho apagado). Mapa, não
  // busca linear: a vitrine é feita para milhares de cards
  const disponivelPorCard = useMemo(() => {
    const m = new Map<string, Map<string, number>>();
    for (const c of allCards) m.set(c.key, new Map(c.sizes.map((sz) => [sz.size, sz.disponivel])));
    return m;
  }, [allCards]);
  const disponivelDe = (chave: string, tamanho: string) =>
    disponivelPorCard.get(chave)?.get(tamanho);
  // a sacola que voltou foi ENCOLHIDA pelo estoque de hoje: fica dito na
  // sacola até o pedido sair (a cliente precisa saber que não é o que deixou)
  const [avisoDaSacola, setAvisoDaSacola] = useState<string | null>(null);

  const [cart, setCart] = useState<Cart>({});
  const [activeCat, setActiveCat] = useState(0);

  // Qual guarda-chuva está sendo visto AGORA: sai da categoria ativa, que o
  // observador de rolagem já mantém atualizada. Assim a barra de cima se
  // acende sozinha quando a rolagem passa de "Blusas" para "Shorts" — sem
  // observador novo e sem estado paralelo para desencontrar.
  const tipoAtivo = grupos.length
    ? (grupos.find((g) => g.categorias.includes(categories[activeCat]))?.tipo ??
      grupos[0].tipo)
    : "";
  // A barra de baixo mostra só as categorias do tipo que está sendo visto.
  const categoriasVisiveis = grupos.length
    ? (grupos.find((g) => g.tipo === tipoAtivo)?.categorias ?? categories)
    : categories;
  /**
   * LUPA DA VITRINE.
   *
   * Com 178 produtos (e um card por COR, o que vira centenas de cards),
   * achar uma peça rolando a página é impossível. Incidente real: a peça
   * estava no ar, o conferidor provou, e a loja continuava dizendo "não
   * aparece" — ela não conseguia encontrar. Procura por nome, código, cor,
   * categoria e etiquetas, sem acento e sem maiúscula.
   */
  const [busca, setBusca] = useState("");
  const achados = useMemo(() => procurarPecas(allCards, busca), [allCards, busca]);
  const procurando = busca.trim().length > 0;

  /**
   * LINK DIRETO PARA UMA PEÇA (`?peca=<id>`).
   *
   * Nasceu de uma discussão que não terminava: o sistema dizia "a peça está
   * no catálogo", a loja dizia "não está". Com este link a conversa acaba em
   * um clique — abre a vitrine já com a peça na tela. Serve também para a
   * vendedora mandar UMA peça para a cliente, em vez do catálogo inteiro.
   * Peça que não existe mais não quebra nada: a vitrine abre normal.
   */
  const pecaAbertaRef = useRef(false);
  useEffect(() => {
    if (pecaAbertaRef.current || allCards.length === 0) return;
    const alvo = new URLSearchParams(window.location.search).get("peca");
    if (!alvo) return;
    pecaAbertaRef.current = true;
    const card = allCards.find((c) => c.product.id === alvo);
    if (card) openSheet(card);
  }, [allCards]);

  const [sheet, setSheet] = useState<CardItem | null>(null);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [bagOpen, setBagOpen] = useState(false);
  const [toast, setToast] = useState("");
  // "Nome da loja" saiu daqui (23/09/2026): era campo fixo e virou opção do
  // cardápio da RN-027 (campo LOJA) — só aparece para a loja que o marcar
  const [client, setClient] = useState({ nome: "", fone: "" });
  // a loja digitada num rascunho de ANTES da mudança, preservada enquanto a
  // loja não pede o campo (o rascunho é reescrito a cada tecla)
  const lojaLegadaRef = useRef("");
  // campos extras que ESTA loja pediu (RN-027) — ex.: { CEP: "57000-000" }
  const [extras, setExtras] = useState<Record<string, string>>({});

  // ---- Sacola persistente: sobrevive a sair do catálogo e voltar ----------
  // Guardada NO APARELHO do cliente (localStorage), separada por loja e por
  // campanha (preços diferem). Expira em 7 dias; itens que saíram do catálogo
  // são descartados na volta. Os dados do cliente também voltam preenchidos.
  // sacola por LOJA e por TABELA: quem abre o link de atacado não herda a
  // sacola montada no varejo (preços diferentes, mínimos diferentes)
  /**
   * A OFERTA QUE A VITRINE MOSTRA: o catálogo de campanha (`promo`) e a
   * condição do link (`condicoes`, RN-040) aparecem igual para a cliente —
   * faixa no topo e preço antigo riscado. Só o caminho do servidor é
   * diferente, e ele vai no payload, não aqui.
   */
  const oferta =
    promo ?? (condicoes && condicoes.discount > 0
      ? { name: condicoes.name, slug: condicoes.slug, discount: condicoes.discount }
      : null);
  // A SACOLA NÃO ENTRA NA CONTA DO LINK DE CAMPANHA (revisão de 01/09/2026):
  // ela guarda só QUANTIDADES — o preço é sempre recalculado no servidor
  // (RN-009) e redesenhado a cada abertura —, então não havia valor velho a
  // proteger. Amarrar a chave à campanha fazia o contrário do prometido:
  // pausar a campanha trocava a chave por baixo de quem estava escolhendo e
  // a sacola montada sumia da tela.
  const storeKey = `ap-sacola:${storeSlug}${promo ? `:${promo.slug}` : ""}${
    tabela ? `:l:${tabela.code}` : ""
  }`;
  const clientKey = `ap-cliente:${storeSlug}`;
  const cartLoadedRef = useRef(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw) {
        const saved = JSON.parse(raw) as { at?: number; cart?: Cart };
        const fresh = saved.at && Date.now() - saved.at < 7 * 24 * 60 * 60 * 1000;
        if (fresh && saved.cart) {
          const validKeys = new Set(allCards.map((c) => c.key));
          const restored: Cart = {};
          for (const [key, sizes] of Object.entries(saved.cart)) {
            if (!validKeys.has(key)) continue;
            const clean = Object.fromEntries(
              Object.entries(sizes).filter(
                ([, q]) => Number.isInteger(q) && (q as number) > 0
              )
            );
            if (Object.keys(clean).length) restored[key] = clean as Record<string, number>;
          }
          // a sacola de ONTEM passa pelo estoque de HOJE (RN-067): peça que
          // zerou sai, quantidade acima do disponível desce até ele — senão a
          // cliente confirmava 8 de uma peça que já só tinha 1
          const { sacola, ajustou } = limitarSacola(restored, disponivelDe);
          if (Object.keys(sacola).length) setCart(sacola);
          if (ajustou) avisarSacolaAjustada();
        }
      }
      const rawClient = localStorage.getItem(clientKey);
      if (rawClient) {
        const c = JSON.parse(rawClient) as {
          loja?: string;
          nome?: string;
          fone?: string;
          extras?: Record<string, string>;
        };
        setClient({ nome: c.nome ?? "", fone: c.fone ?? "" });
        // volta só o que a loja AINDA pede (configuração pode ter mudado)
        if (c.extras || c.loja) {
          const volta: Record<string, string> = {};
          for (const f of formFields) {
            // rascunho antigo guardava a loja FORA dos extras (era campo
            // fixo): quem pede LOJA hoje aproveita o que já foi digitado
            const v =
              f.campo === "LOJA"
                ? (c.extras?.[f.campo] ?? c.loja)
                : c.extras?.[f.campo];
            if (typeof v === "string" && v) volta[f.campo] = v;
          }
          if (Object.keys(volta).length) setExtras(volta);
        }
        // loja digitada num rascunho ANTIGO, numa loja que (ainda) não pede
        // LOJA: fica guardada de lado — sem isto, o salvamento logo abaixo
        // reescrevia o rascunho sem ela e, quando a loja ligasse a opção,
        // não haveria mais o que aproveitar (achado da revisão, 23/09/2026)
        if (c.loja && !formFields.some((f) => f.campo === "LOJA")) {
          lojaLegadaRef.current = c.loja;
        }
      }
    } catch {}
    cartLoadedRef.current = true;

    // LINK MÁGICO DA RECUPERAÇÃO (?sacola=): a cliente recebeu no WhatsApp o
    // link que REMONTA a sacola abandonada — pode ser em outro aparelho, ou
    // com o armazenamento já vencido. Os itens vêm do servidor e entram por
    // cima do que houver (o link é a intenção mais recente da cliente).
    try {
      const token = new URLSearchParams(window.location.search).get("sacola");
      if (token) {
        fetch(`/api/catalogo/sacola?token=${encodeURIComponent(token)}&slug=${encodeURIComponent(storeSlug)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (data: {
              itens?: { productId?: string | null; name: string; color?: string | null; size?: string | null; qty: number }[];
            } | null) => {
              if (!data?.itens?.length) return;
              const restaurada: Cart = {};
              for (const item of data.itens) {
                // acha o card do produto+cor: pelo id (certeiro) ou pelo nome
                const card = allCards.find(
                  (c) =>
                    (item.productId && c.key.startsWith(`${item.productId}|`) &&
                      (!item.color || c.key === `${item.productId}|${item.color}`)) ||
                    (!item.productId && c.product.name === item.name)
                );
                if (!card || !item.size || item.qty <= 0) continue;
                restaurada[card.key] = {
                  ...(restaurada[card.key] ?? {}),
                  [item.size]: item.qty,
                };
              }
              // SÓ tamanho que ainda existe, com estoque e até o que há HOJE
              // volta à sacola (RN-067, a MESMA régua da sacola do aparelho)
              // — sem esta peneira, peça esgotada voltava, a cliente
              // confirmava e a loja só descobria na separação
              const { sacola: restauradaQueCabe, ajustou } = limitarSacola(restaurada, disponivelDe);
              if (ajustou) avisarSacolaAjustada();
              if (Object.keys(restauradaQueCabe).length) {
                // mescla POR TAMANHO: o que a cliente já tinha na sacola
                // deste aparelho não pode sumir (sobrescrever o card inteiro
                // apagava o "M:2" local quando a abandonada só tinha "G:1")
                setCart((atual) => {
                  const proximo = { ...atual };
                  for (const [key, sizes] of Object.entries(restauradaQueCabe)) {
                    proximo[key] = { ...(proximo[key] ?? {}), ...sizes };
                  }
                  return proximo;
                });
                setBagOpen(true); // a sacola abre mostrando que está pronta
              }
            }
          )
          .catch(() => {});
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!cartLoadedRef.current) return;
    try {
      if (Object.keys(cart).length === 0) localStorage.removeItem(storeKey);
      else localStorage.setItem(storeKey, JSON.stringify({ at: Date.now(), cart }));
    } catch {}
  }, [cart, storeKey]);
  useEffect(() => {
    if (!cartLoadedRef.current) return;
    try {
      if (client.nome || client.fone || Object.keys(extras).length || lojaLegadaRef.current)
        localStorage.setItem(
          clientKey,
          JSON.stringify({
            ...client,
            // a loja do rascunho antigo continua guardada até a loja pedir o
            // campo (aí ela migra para os extras na restauração)
            ...(lojaLegadaRef.current ? { loja: lojaLegadaRef.current } : {}),
            extras,
          })
        );
    } catch {}
  }, [client, extras, clientKey]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const catNavRef = useRef<HTMLDivElement | null>(null);
  const [catArrows, setCatArrows] = useState({ left: false, right: false });
  // mede a altura real do cabeçalho (varia conforme o logo) para que a barra
  // de categorias grude logo abaixo e o scroll das seções fique correto —
  // assim o cabeçalho pode "abraçar" o logo, com altura mínima.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const catNavBarRef = useRef<HTMLElement | null>(null);
  /**
   * ALTURA REAL do que fica grudado no topo (cabeçalho + barras).
   *
   * Antes eram três números CRAVADOS no código (140, 140, 74). Bastou a lupa
   * nova crescer a barra alguns pixels para tudo desalinhar: tocar em
   * "Conjuntos de calça" parava no lugar errado e a barra acendia o tipo
   * errado. Número cravado em altura é sempre uma bomba-relógio — agora é
   * medido de verdade e refeito sozinho quando a barra muda de tamanho.
   */
  const [alturaFixa, setAlturaFixa] = useState(150);
  /**
   * Enquanto a rolagem suave está a caminho, o vigia de rolagem fica QUIETO.
   * Sem isso, as seções que passam voando no meio do caminho acendem o chip
   * errado — e a barra "pisca" e para acesa em outro tipo (foi o que a loja
   * viu: seção de Legging na tela e "Conjuntos de short" aceso).
   */
  const spyTravadoAte = useRef(0);
  function irParaSecao(cat: string) {
    const alvo = categories.indexOf(cat);
    if (alvo >= 0) setActiveCat(alvo); // a barra responde na hora
    spyTravadoAte.current = Date.now() + 900;
    sectionRefs.current[cat]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---- Tracking Engine (Inteligência Comercial) ----
  const trackerRef = useRef<CatalogTracker | null>(null);
  // ORIGEM QUE SOBREVIVE: o ?ref da vendedora (e utm/c) fica guardado no
  // aparelho por 7 dias — a cliente que volta amanhã SEM o link continua
  // sendo venda de quem mandou (a sacola sobrevivia, a comissão não)
  const origemRef = useRef<Record<string, string | null>>(tracking);
  const [showConsent, setShowConsent] = useState(false);
  const orderSentRef = useRef(false);
  const cartRef = useRef({ pieces: 0, value: 0 });

  // ---- Registro do pedido: nunca perder uma venda ----
  // "enviando" enquanto o servidor não confirma; "erro" quando nem
  // insistindo deu — a cliente vê, e o pedido fica guardado para a próxima
  // vez que ela abrir o catálogo.
  const [envio, setEnvio] = useState<"parado" | "enviando" | "ok" | "erro">("parado");
  /** recusa do servidor em texto (mínimo do atacado, link vencido) */
  const [erroDoEnvio, setErroDoEnvio] = useState<string | null>(null);
  // protocolo da última sacola enviada nesta visita — é o que permite
  // reconhecer o segundo clique antes de abrir o WhatsApp de novo

  // Rede de segurança: ao abrir o catálogo, reenvia pedido que ficou para
  // trás numa visita anterior (internet caiu no momento do envio).
  useEffect(() => {
    if (typeof window === "undefined") return;
    reenviarPendentes({ storage: window.localStorage }).catch(() => {});
  }, []);
  /**
   * A FOTO DA SACOLA que viaja junto de cada evento de sacola (meta.sacola).
   * A Recuperação remonta o carrinho abandonado por ELA — reconstruir pelos
   * eventos agregados errava: o evento da ficha traz os tamanhos juntos
   * ("P,M"), o delta total e o TOTAL da sacola como "value", e o lixinho
   * removia sem dizer o tamanho. A foto é o estado real, item por item.
   */
  const fotoDaSacola = (c: Cart) =>
    Object.entries(c).flatMap(([key, sizes]) => {
      const card = allCards.find((x) => x.key === key);
      if (!card) return [];
      return Object.entries(sizes)
        .filter(([, q]) => q > 0)
        .map(([size, q]) => ({
          productId: card.product.id,
          name: card.product.name,
          color: card.color,
          size,
          qty: q,
          price: precoDoTam(card, size),
        }));
    });

  const t = (e: EventoDaVitrine) => trackerRef.current?.track(e);

  useEffect(() => {
    // resolve a origem ANTES de abrir a sessão: URL manda; sem parâmetro,
    // vale a origem lembrada no aparelho (7 dias)
    origemRef.current = lembrarOrigem(window.localStorage, storeSlug, tracking);
    trackerRef.current = new CatalogTracker(storeSlug);
    const consent = getConsent();
    if (consent === "granted") {
      trackerRef.current.start(origemRef.current.ref, origemRef.current);
    } else if (consent === null) {
      setShowConsent(true);
    }
    const onHide = () => {
      // ajuste de tamanho que ainda esperava para ser contado sai antes
      registrarAjuste();
      if (cartRef.current.pieces > 0 && !orderSentRef.current) {
        trackerRef.current?.track({
          type: "order_abandoned",
          value: cartRef.current.value,
          qty: cartRef.current.pieces,
        });
        trackerRef.current?.flush(true);
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      trackerRef.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalPieces = Object.values(cart).reduce((a, s) => a + sum(s), 0);
  const totalValue = Object.entries(cart).reduce((acc, [key, sizes]) => {
    const card = allCards.find((c) => c.key === key);
    return card ? acc + valorDoCard(card, sizes) : acc;
  }, 0);

  useEffect(() => {
    cartRef.current = { pieces: totalPieces, value: totalValue };
  }, [totalPieces, totalValue]);

  const catPieces = (cat: string) =>
    (cardsByCategory.get(cat) ?? []).reduce(
      (a, c) => a + (cart[c.key] ? sum(cart[c.key]) : 0),
      0
    );

  /* scroll-spy das seções */
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        // rolagem suave a caminho: o vigia espera o destino chegar
        if (Date.now() < spyTravadoAte.current) return;
        for (const en of entries) {
          if (en.isIntersecting) {
            const idx = Number((en.target as HTMLElement).dataset.step);
            setActiveCat((prev) => {
              if (prev !== idx && categories[idx]) {
                trackerRef.current?.track({
                  type: "category_view",
                  category: categories[idx],
                });
              }
              return idx;
            });
          }
        }
      },
      // a margem de cima é a altura MEDIDA do que fica grudado no topo:
      // seção escondida atrás da barra não pode acender o chip
      { rootMargin: `-${alturaFixa}px 0px -55% 0px`, threshold: 0 }
    );
    Object.values(sectionRefs.current).forEach(
      (el) => el && observer.observe(el)
    );
    return () => observer.disconnect();
  }, [categories, alturaFixa]);

  /* setas ‹ › da barra de categorias — só aparecem quando há o que rolar */
  const syncCatArrows = () => {
    const el = catNavRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setCatArrows({ left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 });
  };
  useEffect(() => {
    syncCatArrows();
    window.addEventListener("resize", syncCatArrows);
    return () => window.removeEventListener("resize", syncCatArrows);
  }, [categories]);

  // altura do cabeçalho + barra de categorias → CSS vars (para sticky/scroll)
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const update = () => {
      const hh = headerRef.current?.offsetHeight ?? 0;
      const nh = catNavBarRef.current?.offsetHeight ?? 0;
      root.style.setProperty("--cat-hdr", `${hh}px`);
      root.style.setProperty("--cat-sticky", `${hh + nh}px`);
      // +6px de folga para o título da seção não encostar na barra
      setAlturaFixa(hh + nh + 6);
    };
    update();
    const ro = new ResizeObserver(update);
    if (headerRef.current) ro.observe(headerRef.current);
    if (catNavBarRef.current) ro.observe(catNavBarRef.current);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [logoSize, identity.logoUrl]);

  // Sacola/ficha aberta: TRAVA a rolagem da página de fundo (a MESMA trava
  // das janelas do app — era uma cópia deste mesmo truque de iOS, sem o
  // reflow que devolve o lugar da lista ao fechar).
  useTravarFundo(bagOpen || !!sheet);

  /**
   * A CLIENTE ESTÁ DIGITANDO NA SACOLA (teclado aberto): a gaveta ocupa a
   * área visível inteira e o rodapé encolhe ao botão — a barra do mínimo e a
   * conferência do telefone voltam quando o teclado fecha. Sem isso, num
   * iPhone com o teclado aberto, cabeçalho + rodapé ocupavam a sobra toda e
   * o campo digitado sumia (print do dono, 15/10/2026). O soltar espera um
   * instante: trocar de campo não pode fazer o rodapé piscar.
   */
  const sacolaRef = useRef<HTMLElement>(null);
  const [digitandoNaSacola, setDigitandoNaSacola] = useState(false);
  const soltouCampoDaSacola = () => {
    setTimeout(() => {
      const ativo = document.activeElement;
      setDigitandoNaSacola(!!ativo && ativo.tagName === "INPUT" && !!sacolaRef.current?.contains(ativo));
    }, 200);
  };
  const scrollCats = (dir: 1 | -1) => {
    const el = catNavRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(el.clientWidth * 0.75, 200), behavior: "smooth" });
  };

  function openSheet(card: CardItem) {
    t({
      type: "product_view",
      productId: card.product.id,
      productName: card.product.name,
      category: card.product.category,
      color: card.color,
    });
    t({ type: "color_select", color: card.color, productId: card.product.id });
    const existing = cart[card.key] ?? {};
    const d: Record<string, number> = {};
    // o que já está na sacola volta para a grade JÁ no teto de hoje (RN-067)
    for (const s of card.sizes) d[s.size] = limitarQuantidade(existing[s.size] ?? 0, s.disponivel);
    setDraft(d);
    setSheet(card);
  }
  function closeSheet() {
    setSheet(null);
  }
  function openBag() {
    t({ type: "cart_open", value: totalValue, qty: totalPieces });
    setBagOpen(true);
  }
  function closeBag() {
    registrarAjuste();
    t({ type: "cart_close", value: totalValue, qty: totalPieces });
    setBagOpen(false);
  }
  function showToast(msg: string) {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 1900);
  }
  /** a sacola que voltou não é a que a cliente deixou: avisa na hora e na sacola */
  function avisarSacolaAjustada() {
    const msg = "Ajustamos as quantidades da sua sacola ao estoque de hoje.";
    setAvisoDaSacola(msg);
    showToast(msg);
  }

  /**
   * AJUSTAR TAMANHO DENTRO DA SACOLA (13/11/2026): a cliente tira (ou muda)
   * um tamanho sem perder a peça inteira. A quantidade passa pelo teto de
   * sempre (RN-067), e o registro é UM evento pelo saldo, mandado quando ela
   * para de tocar — um por toque inflaria os rankings (auditoria 06/08/2026).
   */
  const [ajustando, setAjustando] = useState<string | null>(null);
  const ajusteRef = useRef<{
    chave: string;
    qtyAntes: number;
    qtyDepois: number;
    base: Omit<EventoDaVitrine, "type" | "qty">;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  function registrarAjuste() {
    const a = ajusteRef.current;
    if (!a) return;
    clearTimeout(a.timer);
    ajusteRef.current = null;
    const ev = eventoDoAjuste(a.qtyAntes, a.qtyDepois);
    if (ev) t({ ...a.base, type: ev.type, qty: ev.qty });
  }
  function ajustarNaSacola(card: CardItem, size: string, qty: number) {
    const teto = card.sizes.find((s) => s.size === size)?.disponivel ?? 0;
    const ordem = card.sizes.map((s) => s.size);
    const proximo = ajustarTamanhoNaSacola(cart, card.key, size, qty, teto, ordem);
    const antes = cart[card.key] ? sum(cart[card.key]) : 0;
    const depois = proximo[card.key] ? sum(proximo[card.key]) : 0;
    // em dinheiro, cada tamanho pelo preço dele (RN-118)
    const valorAntes = valorDoCard(card, cart[card.key] ?? {});
    const valorDepois = valorDoCard(card, proximo[card.key] ?? {});
    // o ajuste de OUTRA peça que ainda esperava sai antes deste começar
    if (ajusteRef.current && ajusteRef.current.chave !== card.key) registrarAjuste();
    const qtyAntes = ajusteRef.current?.qtyAntes ?? antes;
    if (ajusteRef.current) clearTimeout(ajusteRef.current.timer);
    ajusteRef.current = {
      chave: card.key,
      qtyAntes,
      qtyDepois: depois,
      base: {
        productId: card.product.id,
        productName: card.product.name,
        category: card.product.category,
        color: card.color,
        size: Object.keys(proximo[card.key] ?? {}).join(","),
        value: totalValue - valorAntes + valorDepois,
        meta: { sacola: fotoDaSacola(proximo) },
      },
      timer: setTimeout(registrarAjuste, 1200),
    };
    setCart((prev) => ajustarTamanhoNaSacola(prev, card.key, size, qty, teto, ordem));
    // zerou o último tamanho: a peça saiu, e o painel dela fecha junto
    if (depois === 0) setAjustando(null);
  }

  function addToBag() {
    if (!sheet) return;
    registrarAjuste();
    const clean: Record<string, number> = {};
    for (const [size, qty] of Object.entries(draft)) {
      // segunda passada pelo teto (RN-067): o `+` já para nele, mas a sacola
      // nunca recebe mais do que a vitrine sabe que existe
      const teto = sheet.sizes.find((s) => s.size === size)?.disponivel ?? 0;
      const cabe = limitarQuantidade(qty, teto);
      if (cabe > 0) clean[size] = cabe;
    }
    const prevQty = cart[sheet.key] ? sum(cart[sheet.key]) : 0;
    const newQty = sum(clean);
    // cada tamanho pelo preço dele (RN-118)
    const newTotal =
      totalValue - valorDoCard(sheet, cart[sheet.key] ?? {}) + valorDoCard(sheet, clean);
    const proximoCart = { ...cart };
    if (Object.keys(clean).length) proximoCart[sheet.key] = clean;
    else delete proximoCart[sheet.key];
    // trocar só a grade (P→M, mesma quantidade) NÃO é peça nova na sacola:
    // o "+Sacola" dos rankings inflava a cada ajuste (auditoria 06/08/2026)
    if (newQty !== prevQty) {
      t({
        type: newQty > prevQty ? "cart_add" : "cart_remove",
        productId: sheet.product.id,
        productName: sheet.product.name,
        category: sheet.product.category,
        color: sheet.color,
        size: Object.keys(clean).join(","),
        qty: Math.abs(newQty - prevQty),
        value: newTotal,
        meta: { sacola: fotoDaSacola(proximoCart) },
      });
    }
    setCart((prev) => {
      const next = { ...prev };
      if (Object.keys(clean).length) next[sheet.key] = clean;
      else delete next[sheet.key];
      return next;
    });
    closeSheet();
    showToast("Adicionado ao pedido");
  }

  function sendOrder() {
    if (!whatsapp) return;
    registrarAjuste();
    t({ type: "checkout_start", value: totalValue, qty: totalPieces });
    if (minOrderMode === "PECAS" && totalPieces < minOrder) {
      const falta = minOrder - totalPieces;
      showToast(`Faltam ${contar(falta, unidadeDaLoja)} para o mínimo de ${minOrder}`);
      return;
    }
    if (atacadoBloqueado) {
      openBag();
      showToast(
        `Complete a quantidade mínima de ${faltasDoAtacado[0].nome} (mínimo ${faltasDoAtacado[0].minimo})`
      );
      return;
    }
    if (minOrderMode === "VALOR" && totalValue < minOrderValue) {
      showToast(`Faltam ${fmt(minOrderValue - totalValue)} para o pedido mínimo de ${fmt(minOrderValue)}`);
      return;
    }
    // Nome e telefone são obrigatórios: o telefone é a identificação do
    // cliente (puxa o cadastro existente na base da loja, se houver).
    const foneDigits = client.fone.replace(/\D/g, "");
    const foneInternacional = client.fone.trim().startsWith("+");
    if (!client.nome.trim()) {
      openBag();
      showToast("Preencha seu nome para enviar o pedido");
      return;
    }
    // 10 ou 11 dígitos EXATOS: é nesse número que a loja vai responder, e
    // dígito a mais ou a menos vira cliente fantasma que nunca recebe nada
    // internacional (+) tem formato livre, mas precisa de número de verdade:
    // "+" ou "+55" sozinhos passavam e o pedido nascia sem como responder
    if (foneInternacional && foneDigits.length < 8) {
      openBag();
      showToast("Telefone incompleto: escreva o número todo");
      return;
    }
    if (!foneInternacional && foneDigits.length !== 10 && foneDigits.length !== 11) {
      openBag();
      showToast(
        foneDigits.length > 11
          ? "O telefone tem dígitos demais — confira o número com DDD"
          : "Telefone incompleto: escreva o DDD e o número todo"
      );
      return;
    }
    // CELULAR SEM O 9 (relato 29/09/2026): "(35) 9971-3320" passava como se
    // fosse fixo, a loja respondia num número que não existe e a venda morria
    // em silêncio. Oito números começando com 6–9 não existem mais.
    const comNove = foneInternacional ? null : celularSemONove(client.fone);
    if (comNove) {
      openBag();
      showToast(`Celular tem 9 números depois do DDD — faltou o 9? Ex.: ${mascaraTelefoneBR(comNove)}`);
      return;
    }
    // campos extras que ESTA loja marcou como obrigatórios (RN-027) — a
    // trava é aqui no formulário; o servidor aceita sem (pedido não se perde)
    for (const f of formFields) {
      if (f.obrigatorio && !(extras[f.campo] ?? "").trim()) {
        openBag();
        showToast(`Preencha o campo ${CAMPOS_DO_PEDIDO[f.campo].rotulo} para enviar o pedido`);
        return;
      }
    }
    let msg = `*Novo pedido — ${storeName}*\n`;
    if (oferta) msg += `_Campanha: ${oferta.name} (${oferta.discount}% OFF)_\n`;
    // TABELA DE PREÇO no texto: é por esta linha que o "Colar pedido do
    // WhatsApp" sabe recompor os valores certos quando o registro automático
    // falha — sem ela, pedido de atacado era remontado a preço de varejo
    if (tabela) msg += `_Tabela: ${tabela.mode === "ATACADO" ? "Atacado" : "Varejo"}_\n`;
    msg += `\n`;
    for (const cat of categories) {
      const items = (cardsByCategory.get(cat) ?? []).filter((c) => cart[c.key]);
      if (!items.length) continue;
      msg += `*${cat}*\n`;
      for (const c of items) {
        const sizes = cart[c.key];
        const q = sum(sizes);
        const sizeStr = Object.entries(sizes)
          .map(([t, n]) => `${t} ×${n}`)
          .join(", ");
        // loja sem cores: a mensagem também não fala em cor
        msg += `• ${c.product.name}${hideColors ? "" : ` ${c.color}`} — ${sizeStr}  (${contar(q, c.product.unidade)} · ${fmt(valorDoCard(c, sizes))})\n`;
      }
      msg += "\n";
    }
    msg += `*Total:* ${contar(totalPieces, unidadeDaLoja)} · ${fmt(totalValue)}\n`;
    if (client.nome || client.fone || formFields.some((f) => (extras[f.campo] ?? "").trim())) {
      msg += "\n*Cliente*\n";
      if (client.nome) msg += `Nome: ${client.nome}\n`;
      if (client.fone) msg += `Telefone: ${client.fone}\n`;
      // os campos extras da loja também vão na mensagem: é onde a vendedora
      // lê o pedido primeiro (e o "Colar pedido do WhatsApp" preserva tudo)
      for (const f of formFields) {
        const v = (extras[f.campo] ?? "").trim();
        if (v) msg += `${CAMPOS_DO_PEDIDO[f.campo].rotulo}: ${v}\n`;
      }
    }
    msg += "\n_Valores sujeitos a confirmação._";

    // O pedido também é registrado no CRM da loja (tela Pedidos), SEMPRE —
    // mesmo sem dados do cliente. Com telefone, entra ainda como lead
    // (conversa + oportunidade) via Lead Intake Engine no servidor.
    const orderItems = allCards
      .filter((c) => cart[c.key])
      .flatMap((c) =>
        Object.entries(cart[c.key]).map(([size, quantity]) => ({
          productId: c.product.id,
          color: c.color,
          size,
          quantity,
        }))
      );
    // PROTOCOLO: o pedido é guardado no aparelho ANTES de sair. Se o envio
    // falhar, o catálogo insiste — e ainda tenta de novo na próxima visita.
    // PROTOCOLO DERIVADO DA SACOLA (não sorteado).
    //
    // Incidente real: com o registro lento, a cliente mandava pelo WhatsApp,
    // voltava, via a tela ainda "enviando" e CLICAVA DE NOVO. Cada clique
    // sorteava um protocolo novo — o servidor não reconhecia o repetido e
    // criava um SEGUNDO pedido, com a mesma peça reservada duas vezes.
    // Mesma sacola + mesma cliente + mesmo dia = mesmo protocolo, e aí o
    // servidor devolve o pedido que já existe.
    const pendente = {
      // protocolo definido MAIS ABAIXO pela sacola: mesma sacola = mesmo
      // protocolo = mesmo pedido (a cliente apertando duas vezes não cria dois)
      clientRef: "",
      at: Date.now(),
      tentativas: 0,
      payload: {
        company: storeSlug,
        items: orderItems,
        customer: {
          name: client.nome || undefined,
          phone: client.fone || undefined,
          // campos extras (RN-027): a chave do payload vem do cardápio — o
          // mesmo lugar que o servidor lê, para nada se perder no caminho
          // (a loja, quando pedida, viaja daqui como `store` — a chave de
          // sempre, que o servidor escreve na nota do pedido)
          ...Object.fromEntries(
            formFields
              .map(({ campo }) => [
                CAMPOS_DO_PEDIDO[campo].payload,
                // o teto do cardápio vale também para valor RESTAURADO de
                // rascunho (o maxLength do campo só limita o que se digita):
                // sem ele, um valor comprido de antes derrubava o pedido
                // INTEIRO na validação da rota (achado da revisão)
                (extras[campo] ?? "").trim().slice(0, CAMPOS_DO_PEDIDO[campo].max) || undefined,
              ])
              .filter(([, v]) => v !== undefined)
          ),
        },
        message: msg,
        // atribuição do link rastreado: vendedor (?ref) e cliente (?c) — da
        // URL ou LEMBRADA no aparelho (a comissão não morre da noite pro dia)
        ref: origemRef.current.ref || undefined,
        c: origemRef.current.c || undefined,
        // campanha: o servidor recalcula os preços com o desconto dela
        promo: promo?.slug || undefined,
        // condição do link de campanha (RN-040): o servidor reconfere e
        // recalcula. Vai separado do `ref` de propósito — o `ref` LEMBRADO no
        // aparelho mantém a comissão da vendedora (RN-005), mas emprestar
        // desconto a quem entrou pelo catálogo normal faria a vitrine mostrar
        // um preço e o pedido cobrar outro
        campanha: condicoes?.slug || undefined,
        // O DESCONTO QUE ELA VIU. Sem ele, editar a condição no meio do
        // caminho (ou o reenvio automático da RN-010, dias depois) gravaria
        // um valor diferente do que a vitrine e a mensagem do WhatsApp
        // disseram — achado da revisão de 01/09/2026
        campanhaDesconto: condicoes ? condicoes.discount : undefined,
        // tabela de preço deste endereço: o servidor recalcula os preços
        // por ela e carimba no pedido (nunca confia no valor da tela)
        link: tabela?.code || undefined,
        // sessão de navegação → o pedido; é o que liga faturamento a canal
        trackSessionId: trackerRef.current?.session || undefined,
      } as Record<string, unknown>,
    };
    if (typeof window !== "undefined") {
      // MESMA SACOLA = MESMO PEDIDO. A sacola não é limpa depois de enviar e o
      // WhatsApp abre noutra aba: a cliente volta, vê a sacola cheia (parece
      // que não foi) e aperta de novo. Sem isto, cada toque criava um pedido
      // novo e o estoque era reservado em dobro.
      // JÁ MANDOU ESTA MESMA SACOLA? Consultado ANTES do protocoloDaSacola
      // (que grava o registro na primeira vez) e lido do APARELHO, não da
      // memória da aba: no celular, a volta do WhatsApp costuma RECARREGAR o
      // catálogo — o aviso em useRef zerava e a cliente reenviava a mesma
      // mensagem sem nenhuma pergunta (era o "pedido duplicado" na conversa).
      const sacolaRepetida = sacolaJaEnviada(window.localStorage, pendente.payload);
      pendente.clientRef = protocoloDaSacola(window.localStorage, pendente.payload);
      pendente.payload.clientRef = pendente.clientRef;

      // O protocolo repetido já impede o PEDIDO duplicado. Mas sem este
      // aviso a vendedora ainda receberia a MESMA MENSAGEM outra vez — e foi
      // justamente isso que fez a loja achar que eram dois pedidos.
      // `sacolaRepetida` só é true com o registro CONFIRMADO pelo servidor
      // (marcarRegistrado) — o aviso nunca diz "a loja já recebeu" à toa, e
      // recusar aqui é sempre seguro.
      if (sacolaRepetida) {
        const repetir = window.confirm(
          "Você já enviou este pedido agora há pouco.\n\n" +
            "Ele foi registrado e a loja já recebeu — enviar de novo só manda " +
            "a mesma mensagem outra vez.\n\nQuer enviar mesmo assim?"
        );
        if (!repetir) {
          setEnvio("ok");
          return;
        }
      }

      // pedido enviado: limpa a sacola salva no aparelho (uma visita futura
      // começa limpa; a sacola na tela permanece até a página fechar).
      // DEPOIS do aviso: recusar o reenvio não pode contar conversão nem
      // mexer em nada — a cliente não enviou coisa alguma.
      try {
        localStorage.removeItem(storeKey);
        setAvisoDaSacola(null);
      } catch {}

      // Tracking Engine: conversão + unificação do visitante anônimo
      orderSentRef.current = true;
      t({ type: "order_submitted", value: totalValue, qty: totalPieces });
      trackerRef.current?.flush(true);
      if (client.fone.replace(/\D/g, "").length >= 8) {
        trackerRef.current?.identify(client.fone);
      }

      guardarPendente(window.localStorage, pendente);
      setErroDoEnvio(null);
      setEnvio("enviando");
      registrarComInsistencia(pendente, {
        storage: window.localStorage,
        // recusa do servidor (quantidade mínima do atacado, link vencido):
        // a cliente PRECISA saber — antes o pedido sumia calado
        aoRecusar: (motivo) => {
          if (motivo) {
            setErroDoEnvio(motivo);
            openBag();
          }
        },
        // trava de ritmo (RN-044): o pedido está GUARDADO e entra sozinho —
        // a cliente precisa ler isso, não um erro genérico
        aoAguardar: (motivo) => {
          setErroDoEnvio(
            motivo ??
              "Muitos pedidos agora — o seu ficou guardado e será registrado sozinho em alguns minutos."
          );
          openBag();
        },
      })
        .then((ok) => {
          setEnvio(ok ? "ok" : "erro");
          // só o ok do servidor autoriza o aviso a dizer "a loja já recebeu"
          if (ok) marcarRegistrado(window.localStorage, pendente.clientRef);
        })
        .catch(() => setEnvio("erro"));
    }

    // O WhatsApp abre na mesma hora, como sempre: o registro acontece por
    // trás. Segurar a abertura aqui faria o navegador do celular bloquear a
    // janela (ela só abre no toque da cliente).
    const url = `https://wa.me/${whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(msg)}`;
    window.open(url, "_blank") ?? (window.location.href = url);
  }

  /**
   * ATACADO TEM QUANTIDADE MÍNIMA POR MODELO. Vale SÓ no link de atacado
   * (recurso gated): no catálogo normal, e em toda loja que não ativou, esta
   * lista é sempre vazia e nada trava.
   */
  const faltasDoAtacado = useMemo(() => {
    if (tabela?.mode !== "ATACADO") return [];
    const linhas = allCards
      .filter((c) => cart[c.key])
      .flatMap((c) =>
        Object.entries(cart[c.key]).map(([, quantity]) => ({
          productId: c.product.id,
          quantity,
        }))
      );
    const produtos = products.map((p) => ({
      id: p.id,
      name: p.name,
      minQuantity: p.minQuantity,
    }));
    return faltaParaOMinimo(linhas, produtos, "ATACADO");
  }, [tabela?.mode, allCards, cart, products]);
  const atacadoBloqueado = faltasDoAtacado.length > 0;
  /** a palavra do modelo (RN-068) — o aviso do mínimo é por modelo, então é a dele */
  const unidadeDoModelo = (productId: string) =>
    products.find((p) => p.id === productId)?.unidade ?? unidadeDaLoja;
  /** quantas peças há do MODELO inteiro (todas as cores e tamanhos) hoje */
  const disponivelDoModelo = (productId: string) =>
    allCards
      .filter((c) => c.product.id === productId)
      .reduce((soma, c) => soma + c.sizes.reduce((a, sz) => a + sz.disponivel, 0), 0);

  const minActive = minOrderMode === "PECAS" || minOrderMode === "VALOR";
  const minTarget = minOrderMode === "VALOR" ? minOrderValue : minOrder;
  const minCurrent = minOrderMode === "VALOR" ? totalValue : totalPieces;
  const minBlocked = minActive && minCurrent < minTarget;
  const minProgress = minTarget > 0 ? Math.min(100, Math.round((minCurrent / minTarget) * 100)) : 0;
  const minRemainingLabel =
    minOrderMode === "VALOR"
      ? `Faltam ${fmt(minTarget - minCurrent)} para fechar seu pedido`
      : `Faltam ${contar(minTarget - minCurrent, unidadeDaLoja)} para fechar seu pedido`;
  const minStatusLabel =
    minOrderMode === "VALOR"
      ? `${fmt(minCurrent)} de ${fmt(minTarget)} · pedido mínimo`
      : `${minCurrent} de ${contar(minTarget, unidadeDaLoja)} · pedido mínimo`;

  /**
   * O CARD DA PEÇA — um desenho só, usado pelas seções e pela lupa.
   * Duplicar o card era garantir que um dia os dois ficariam diferentes.
   */
  // a folha aberta: o que o cabeçalho anuncia (RN-118) — no varejo/tabela da
  // visita e na linha do atacado, cada um pelo menor preço disponível
  const anuncioDaFolha = sheet
    ? anuncioDoCard(sheet)
    : { preco: 0, cheio: null, varia: false };
  const atacadoDaFolha = sheet
    ? precoDoCard(
        sheet.product.wholesalePrice,
        sheet.sizes.map((t) => ({ size: t.size, available: t.available, preco: t.atacado }))
      )
    : { preco: 0, cheio: null, varia: false };

  const desenharCard = (card: CardItem) => {
    const anuncio = anuncioDoCard(card);
    const inCart = cart[card.key] ? sum(cart[card.key]) : 0;
    const soldOut = card.sizes.every((s) => !s.available);
    return (
      <button
        key={card.key}
        onClick={() => openSheet(card)}
        className="relative text-left rounded-[14px] overflow-hidden flex flex-col active:scale-[0.985] transition border"
        style={{ borderColor: T.line, background: T.bg }}
      >
        {inCart > 0 && (
          <span
            className="absolute top-2 right-2 z-10 min-w-[22px] h-[22px] px-1.5 rounded-xl text-[11px] font-bold flex items-center justify-center"
            style={{ background: T.primary, color: T.secondary, boxShadow: "0 1px 4px rgba(0,0,0,.25)" }}
          >
            {inCart}
          </span>
        )}
        <div className="w-full overflow-hidden relative" style={{ aspectRatio: "3/4", background: T.soft }}>
          {card.product.images[0] && (() => {
            // capa por cor: a foto etiquetada com a cor do card; sem
            // etiqueta, a capa geral — e a janela DELA (RN-107)
            const foto = imagemDaCor(card.product.images, card.color);
            return foto ? (
              <ImagemEnquadrada
                src={foto.url}
                enquadramento={foto.enquadramento ?? null}
                alt={`${card.product.name} ${card.color}`}
                loading="lazy"
                decoding="async"
                style={soldOut ? { filter: "grayscale(1) opacity(.6)" } : undefined}
              />
            ) : null;
          })()}
          {soldOut && (
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="rounded-full bg-gray-800/80 text-white text-[11px] font-bold px-3.5 py-1.5 uppercase tracking-wide">
                Indisponível
              </span>
            </span>
          )}
        </div>
        <div className="px-3 pt-[11px] pb-[13px]">
          {/* loja sem cores (semijoias): o NOME assume o lugar de destaque
              e a bolinha/cor não aparecem */}
          {hideColors ? (
            <p className="text-[15px] font-bold my-1 leading-tight line-clamp-2">
              {card.product.name}
            </p>
          ) : (
            <>
              <p className="text-[10px] uppercase font-semibold m-0" style={{ color: T.muted, letterSpacing: ".12em" }}>
                {card.product.name}
              </p>
              <p className="text-[15px] font-bold my-1 flex items-center gap-[7px] leading-tight">
                <span
                  className="size-3.5 rounded-full shrink-0"
                  style={{ background: swatch(card.color), border: "1px solid rgba(0,0,0,.2)" }}
                />
                {card.color}
              </p>
            </>
          )}
          <p className="text-[15px] font-bold m-0" style={{ color: T.primary }}>
            {/* tamanhos com preços diferentes (RN-118): o card anuncia o
                menor entre os disponíveis, e DIZ que é "a partir de" */}
            {anuncio.varia && (
              // linha própria: no card de duas colunas do celular, ao lado
              // do preço ele empurrava a unidade para a linha de baixo
              <small className="block text-[11px] font-medium leading-tight" style={{ color: T.muted }}>
                a partir de
              </small>
            )}
            {oferta && anuncio.cheio ? (
              <>
                <s className="text-[12px] font-medium mr-1.5" style={{ color: T.muted }}>
                  {fmt(anuncio.cheio)}
                </s>
                {fmt(anuncio.preco)}
              </>
            ) : (
              fmt(anuncio.preco)
            )}{" "}
            <small className="text-[11px] font-medium" style={{ color: T.muted }}>
              / {card.product.unidade.singular}
            </small>
          </p>
          {soldOut && (
            <p className="text-[11px] font-semibold mt-1 m-0" style={{ color: "#B33939" }}>
              Indisponível — consulte reposição
            </p>
          )}
        </div>
      </button>
    );
  };

  return (
    <div
      ref={rootRef}
      className={fontClass}
      style={{ background: T.bg, color: T.ink, minHeight: "100dvh", paddingBottom: 92 }}
    >
      {/* RECIBO DO ENVIO — a cliente enxerga que o pedido foi registrado.
          Antes isso acontecia no escuro: se falhasse, a mensagem chegava no
          WhatsApp da loja e o pedido não existia em lugar nenhum. */}
      {envio !== "parado" && (
        <div
          role="status"
          className="fixed inset-x-0 top-0 z-[60] px-3 pt-3"
          style={{ pointerEvents: "none" }}
        >
          <div
            className="mx-auto max-w-[560px] rounded-xl px-3.5 py-2.5 text-[13px] font-semibold shadow-lg"
            style={{
              background:
                envio === "erro" ? "#fef2f2" : envio === "ok" ? "#ecfdf5" : "#ffffff",
              color: envio === "erro" ? "#9f1239" : envio === "ok" ? "#065f46" : "#334155",
              border: `1px solid ${envio === "erro" ? "#fecdd3" : envio === "ok" ? "#a7f3d0" : "#e2e8f0"}`,
            }}
          >
            {envio === "enviando" && "Registrando seu pedido na loja…"}
            {envio === "ok" && "✓ Pedido registrado! A loja já está com ele."}
            {envio === "erro" &&
              "Seu pedido foi para o WhatsApp, mas não conseguimos registrar na loja. Confirme com a vendedora pelo WhatsApp, por favor."}
          </div>
        </div>
      )}

      {/* TOPBAR */}
      <header ref={headerRef} className="sticky top-0 z-40" style={{ background: T.primary }}>
        {logoSize === "grande" && identity.logoUrl ? (
          // Logo grande centralizado. O cabeçalho "abraça" o logo (altura mínima):
          // o logo ocupa a largura e a altura acompanha, sem sobra de fundo.
          // Layout em flex com espaçador à esquerda (= largura da sacola) para o
          // logo centralizar sem NUNCA sobrepor o botão da sacola.
          <div className="max-w-[680px] lg:max-w-[1200px] mx-auto px-[18px] py-2 lg:py-2.5 flex items-center gap-3">
            <span className="w-[46px] shrink-0" aria-hidden />
            {/* cabeçalho compacto: o logo fica em destaque sem roubar espaço
                das peças (celular 88px, computador 96px) */}
            <img
              src={identity.logoUrl}
              alt={storeName}
              className="flex-1 min-w-0 object-contain max-h-[88px] lg:max-h-[96px]"
            />
            <button
              onClick={openBag}
              aria-label="Abrir pedido"
              className="relative flex items-center justify-center size-[46px] rounded-full shrink-0 active:scale-95 transition"
              style={{ background: T.secondary, color: T.primary }}
            >
              <BagIcon className="size-5" />
              {totalPieces > 0 && (
                <span
                  className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center"
                  style={{ background: T.dark, color: T.secondary, border: `2px solid ${T.primary}` }}
                >
                  {totalPieces}
                </span>
              )}
            </button>
          </div>
        ) : (
          <div className="max-w-[680px] lg:max-w-[1200px] mx-auto px-[18px] py-3.5 flex items-center justify-between gap-3">
            <div className="leading-none min-w-0">
              {identity.logoUrl ? (
                <img
                  src={identity.logoUrl}
                  alt={storeName}
                  className="h-9 max-w-44 object-contain"
                />
              ) : (
                <p
                  className="font-extrabold text-[23px] lowercase truncate"
                  style={{ color: T.secondary, letterSpacing: ".02em" }}
                >
                  {storeName}
                </p>
              )}
            </div>
            <button
              onClick={openBag}
              aria-label="Abrir pedido"
              className="relative flex items-center justify-center size-[46px] rounded-full shrink-0 active:scale-95 transition"
              style={{ background: T.secondary, color: T.primary }}
            >
              <BagIcon className="size-5" />
              {totalPieces > 0 && (
                <span
                  className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center"
                  style={{ background: T.dark, color: T.secondary, border: `2px solid ${T.primary}` }}
                >
                  {totalPieces}
                </span>
              )}
            </button>
          </div>
        )}
      </header>

      {/* FAIXA DA CAMPANHA — desconto já aplicado nos preços */}
      {oferta && (
        <div
          className="text-center px-[18px] py-2"
          style={{ background: T.primary, color: T.secondary }}
        >
          <p className="text-[13px] font-extrabold uppercase tracking-wide m-0">
            🏷 {oferta.name} — {oferta.discount}% OFF
          </p>
          <p className="text-[10.5px] font-medium m-0 opacity-80">
            desconto já aplicado em todos os preços deste catálogo
          </p>
        </div>
      )}

      {/* COMO FUNCIONA — passo a passo visual (orienta o cliente final).
          Celular: 3 passos dividindo a largura (como sempre foi).
          Computador: linha compacta e centralizada com setas (1 › 2 › 3) —
          esticar os passos na tela larga deixava buracos sem sentido. */}
      <section className="max-w-[680px] lg:max-w-[1200px] mx-auto px-[18px] pt-2.5 pb-2">
        <div className="flex items-center gap-2 sm:gap-3 lg:justify-center lg:gap-3.5">
          {[
            { n: 1, label: "Escolha as peças" },
            { n: 2, label: "Monte a sacola" },
            { n: 3, label: "Envie no WhatsApp" },
          ].map((s) => (
            <div key={s.n} className="flex items-center gap-2 flex-1 lg:flex-none min-w-0">
              {s.n > 1 && (
                <span
                  className="hidden lg:inline text-sm font-bold mr-1.5"
                  style={{ color: T.muted }}
                  aria-hidden
                >
                  ›
                </span>
              )}
              <span
                className="shrink-0 size-[22px] rounded-full flex items-center justify-center text-[12px] font-bold"
                style={{ background: T.primary, color: T.secondary }}
              >
                {s.n}
              </span>
              <span
                className="text-[12px] sm:text-[13px] font-semibold leading-[1.1]"
                style={{ color: T.primary }}
              >
                {s.label}
              </span>
            </div>
          ))}
        </div>
        {tagline && (
          <p
            className="mt-1.5 text-[11px] font-medium leading-tight lg:text-center"
            style={{ color: T.muted }}
          >
            {tagline}
          </p>
        )}
      </section>

      {/* BARRA DE MODELOS */}
      <nav
        ref={catNavBarRef}
        className="sticky z-30 border-b"
        style={{
          // gruda logo abaixo do cabeçalho, cuja altura é medida em runtime
          // altura MEDIDA do cabeçalho (o 74 cravado desalinhava a barra
          // sempre que o cabeçalho mudava de tamanho)
          top: "var(--cat-hdr, 74px)",
          background: T.bg,
          borderColor: T.line,
          boxShadow: "0 6px 12px -10px rgba(0,0,0,.3)",
        }}
      >
        <div className="relative max-w-[680px] lg:max-w-[1200px] mx-auto">
          {/* LUPA — sem ela, achar uma peça em 178 produtos era rolar tudo */}
          <div className="px-[18px] pt-[8px] pb-[2px]">
            <div className="relative">
              <span
                className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: T.muted }}
                aria-hidden
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" /></svg>
              </span>
              <input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Procurar peça, cor ou código…"
                aria-label="Procurar no catálogo"
                className="w-full rounded-full pl-9 pr-9 py-[9px] text-[13px] outline-none border"
                style={{ background: T.bg, color: T.ink, borderColor: T.line }}
              />
              {procurando && (
                <button
                  type="button"
                  onClick={() => setBusca("")}
                  aria-label="Limpar busca"
                  className="absolute right-2 top-1/2 -translate-y-1/2 size-6 rounded-full flex items-center justify-center"
                  style={{ background: T.soft, color: T.primary }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                </button>
              )}
            </div>
          </div>

          {/* TIPO DE PEÇA: o guarda-chuva. Só aparece quando a loja organizou as
              categorias em tipos — quem não usa continua com uma barra só.
              Tocar leva à primeira categoria do tipo; rolando, a barra se
              acende sozinha (o tipo sai da categoria ativa). */}
          {!procurando && grupos.length > 1 && (
            <div
              className="flex gap-2 overflow-x-auto px-[18px] pt-[7px] pb-[3px]"
              style={{ scrollbarWidth: "none" }}
            >
              {grupos.map((g) => {
                const active = g.tipo === tipoAtivo;
                return (
                  <button
                    key={g.tipo}
                    onClick={() => irParaSecao(g.categorias[0])}
                    className="shrink-0 rounded-full px-[15px] py-[7px] text-[13px] font-extrabold uppercase tracking-wide whitespace-nowrap transition border"
                    style={
                      active
                        ? { background: T.primary, color: T.secondary, borderColor: T.primary }
                        : { background: "transparent", color: T.muted, borderColor: "transparent" }
                    }
                  >
                    {g.tipo}
                  </button>
                );
              })}
            </div>
          )}

          {/* seta esquerda */}
          {!procurando && catArrows.left && (
            <button
              type="button"
              aria-label="Categorias anteriores"
              onClick={() => scrollCats(-1)}
              className="hidden md:flex items-center justify-center absolute left-1 top-1/2 -translate-y-1/2 z-10 size-7 rounded-full shadow-sm border transition"
              style={{ background: T.bg, color: T.primary, borderColor: T.line }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
            </button>
          )}
          {/* fade nas bordas para indicar continuação */}
          {catArrows.left && (
            <span className="hidden md:block pointer-events-none absolute left-0 top-0 bottom-0 w-10 z-[5]" style={{ background: `linear-gradient(90deg, ${T.bg}, transparent)` }} />
          )}
          {catArrows.right && (
            <span className="hidden md:block pointer-events-none absolute right-0 top-0 bottom-0 w-10 z-[5]" style={{ background: `linear-gradient(270deg, ${T.bg}, transparent)` }} />
          )}
          <div
            hidden={procurando}
            ref={catNavRef}
            onScroll={syncCatArrows}
            // cat-scroll: celular sem barra (dedo); computador com a
            // barrinha de arrastar (pedido da Entre Linhas)
            className="flex gap-2 overflow-x-auto cat-scroll px-[18px] py-[5px]"
          >
            {categoriasVisiveis.map((cat) => {
              const active = categories[activeCat] === cat;
              const has = catPieces(cat) > 0;
              return (
                <button
                  key={cat}
                  onClick={() => irParaSecao(cat)}
                  className="flex items-center gap-2 shrink-0 rounded-full px-[15px] py-[9px] text-[13px] font-semibold whitespace-nowrap transition border"
                  style={
                    active
                      ? { background: T.primary, color: T.secondary, borderColor: T.primary }
                      : { background: T.bg, color: T.primary, borderColor: T.line }
                  }
                >
                  {cat}
                  {has && (
                    <span
                      className="size-[7px] rounded-full"
                      style={{ background: active ? T.secondary : T.primary }}
                    />
                  )}
                </button>
              );
            })}
          </div>
          {/* seta direita */}
          {!procurando && catArrows.right && (
            <button
              type="button"
              aria-label="Próximas categorias"
              onClick={() => scrollCats(1)}
              className="hidden md:flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 z-10 size-7 rounded-full shadow-sm border transition"
              style={{ background: T.bg, color: T.primary, borderColor: T.line }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
            </button>
          )}
        </div>
      </nav>

      {/* RESULTADOS DA LUPA — enquanto procura, a vitrine vira uma lista só.
          Sem isso, a pessoa teria que adivinhar em qual seção olhar. */}
      {procurando && (
        <main>
          <div className="max-w-[680px] lg:max-w-[1200px] mx-auto px-[18px] pt-4">
            <p className="text-[13px] font-bold m-0" style={{ color: T.muted }}>
              {achados.length === 0
                ? `Nada encontrado para “${busca.trim()}”`
                : `${achados.length} ${achados.length === 1 ? "opção encontrada" : "opções encontradas"} para “${busca.trim()}”`}
            </p>
            {achados.length === 0 && (
              <p className="text-[13px] mt-1 m-0" style={{ color: T.muted }}>
                Tente só uma palavra (o nome da peça ou a cor), ou{" "}
                <button
                  type="button"
                  onClick={() => setBusca("")}
                  className="underline font-semibold"
                  style={{ color: T.primary }}
                >
                  ver o catálogo inteiro
                </button>
                .
              </p>
            )}
          </div>
          <div className="max-w-[680px] lg:max-w-[1200px] mx-auto grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 px-3.5 pt-4 pb-2">
            {achados.map(desenharCard)}
          </div>
        </main>
      )}

      {/* SEÇÕES */}
      <main hidden={procurando}>
        {categories.map((cat, i) => {
          const cards = cardsByCategory.get(cat) ?? [];
          // Texto da CATEGORIA (escrito em Produtos → Categorias). Sem texto
          // salvo, cai no antigo: a descrição do primeiro produto — assim
          // nenhuma loja perde o que já aparecia hoje.
          const firstDesc =
            descricaoDaCategoria(categoryDescriptions, cat) ||
            cards[0]?.product.description;
          return (
            <section
              key={cat}
              data-step={i}
              ref={(el) => {
                sectionRefs.current[cat] = el;
              }}
              className="pb-2.5"
              style={{
                // para a seção parar ABAIXO das barras, e não atrás delas
                scrollMarginTop: "var(--cat-sticky, 150px)",
              }}
            >
              <div className="max-w-[680px] lg:max-w-[1200px] mx-auto px-[18px] pt-[10px]">
                <div className="flex items-baseline justify-between gap-2.5 mb-1">
                  <h2 className="font-extrabold text-[20px] uppercase m-0" style={{ letterSpacing: "-.01em" }}>
                    {cat}
                  </h2>
                  <span className="text-xs font-bold whitespace-nowrap" style={{ color: T.muted }}>
                    {cards.length} {cards.length === 1 ? "opção" : "opções"}
                  </span>
                </div>
                {firstDesc && (
                  <p className="m-0 text-[13px] font-medium leading-normal" style={{ color: T.muted }}>
                    {firstDesc}
                  </p>
                )}
              </div>
              <div className="max-w-[680px] lg:max-w-[1200px] mx-auto mt-3.5" style={{ borderTop: `1.5px dashed ${T.line}` }} />

              <div className="max-w-[680px] lg:max-w-[1200px] mx-auto grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 px-3.5 pt-4 pb-2">
                {cards.map(desenharCard)}
              </div>
            </section>
          );
        })}
      </main>

      {/* RODAPÉ */}
      <footer style={{ background: T.primary, color: T.secondary }}>
        <div className="max-w-[680px] lg:max-w-[1200px] mx-auto px-5 pt-[30px] pb-[34px] text-center">
          {identity.logoUrl ? (
            <img
              src={identity.logoUrl}
              alt={storeName}
              className="h-10 max-w-48 object-contain mx-auto mb-3.5"
            />
          ) : (
            <p className="font-extrabold text-[22px] lowercase m-0 mb-3.5" style={{ letterSpacing: ".02em" }}>
              {storeName}
            </p>
          )}
          {whatsapp && (
            <p className="text-[13px] font-medium opacity-90 m-0 mb-1 flex items-center justify-center gap-[7px]">
              <WaIcon className="size-[15px]" />
              Pedidos: +{whatsapp.replace(/\D/g, "")}
            </p>
          )}
          <p className="text-[11px] opacity-60 mt-4 m-0 font-medium">
            © {new Date().getFullYear()} {storeName}
          </p>
          {/* Powered by: cada catálogo divulga a plataforma — quem clicar cai
              na landing e vira lead, marcado com a loja de origem (utm) */}
          <a
            href={`/?utm_source=catalogo&utm_medium=powered-by&utm_campaign=${encodeURIComponent(storeSlug)}`}
            target="_blank"
            rel="noopener"
            className="inline-block text-[11px] font-semibold mt-1.5 opacity-75 hover:opacity-100 underline underline-offset-2 transition"
          >
            ⚡ Feito com AtacadoPro — crie o catálogo da sua marca
          </a>
        </div>
      </footer>

      {/* BARRA FIXA — celular/tablet: barra cheia no rodapé (como sempre) */}
      <div
        className="lg:hidden fixed inset-x-0 bottom-0 z-20 border-t"
        style={{ background: T.bg, borderColor: T.line, padding: "12px 18px calc(12px + env(safe-area-inset-bottom,0))" }}
      >
        <div className="max-w-[680px] mx-auto">
          <button
            onClick={totalPieces > 0 ? sendOrder : openBag}
            className="w-full flex items-center justify-center gap-[9px] rounded-[14px] p-4 text-[15px] font-bold active:scale-[0.985] transition"
            style={{ background: T.primary, color: T.secondary, letterSpacing: ".01em" }}
          >
            <WaIcon className="size-[19px]" />
            Enviar pedido pelo WhatsApp
            {totalPieces > 0 && (
              <span
                className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-[7px] rounded-xl text-xs font-extrabold ml-[3px]"
                style={{ background: T.secondary, color: T.primary }}
              >
                {totalPieces}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* COMPUTADOR: botão flutuante discreto no canto — não cobre o catálogo;
          fica levemente translúcido e ganha destaque ao passar o mouse */}
      <div className="hidden lg:block fixed right-6 bottom-6 z-20">
        <button
          onClick={totalPieces > 0 ? sendOrder : openBag}
          className="flex items-center gap-2.5 rounded-full pl-4 pr-5 py-3.5 text-[14px] font-bold shadow-xl opacity-75 hover:opacity-100 hover:scale-[1.04] active:scale-[0.98] transition-all"
          style={{ background: T.primary, color: T.secondary, letterSpacing: ".01em" }}
        >
          <WaIcon className="size-5" />
          Enviar pedido
          {totalPieces > 0 && (
            <span
              className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-[7px] rounded-xl text-xs font-extrabold"
              style={{ background: T.secondary, color: T.primary }}
            >
              {totalPieces}
            </span>
          )}
        </button>
      </div>

      {/* CONSENTIMENTO (LGPD) — cookies/rastreamento opcionais */}
      {showConsent && (
        <div
          className="fixed inset-x-3 z-[90] rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center gap-2.5"
          style={{ bottom: 88, background: T.dark, color: "#fff", boxShadow: "0 8px 30px rgba(0,0,0,.35)" }}
        >
          <p className="text-[12px] leading-snug flex-1 m-0 opacity-90">
            Usamos dados de navegação para melhorar sua experiência e ajudar a
            loja a te atender melhor. Você aceita? (LGPD — nenhum dado pessoal
            é coletado sem o seu consentimento)
          </p>
          <div className="flex gap-2 shrink-0">
            <button
              onClick={() => {
                setConsent("denied");
                setShowConsent(false);
              }}
              className="rounded-xl px-3.5 py-2 text-xs font-semibold border border-white/30"
            >
              Recusar
            </button>
            <button
              onClick={() => {
                setConsent("granted");
                setShowConsent(false);
                trackerRef.current?.start(origemRef.current.ref, origemRef.current);
              }}
              className="rounded-xl px-4 py-2 text-xs font-bold"
              style={{ background: T.secondary, color: T.primary }}
            >
              Aceitar
            </button>
          </div>
        </div>
      )}

      {/* TOAST */}
      <div
        className="fixed left-1/2 z-[80] flex items-center gap-2 rounded-[30px] px-5 py-3 text-[13px] font-semibold whitespace-nowrap transition-all duration-200 pointer-events-none"
        style={{
          bottom: 108,
          background: T.primary,
          color: T.secondary,
          opacity: toast ? 1 : 0,
          transform: `translateX(-50%) translateY(${toast ? 0 : 20}px)`,
        }}
      >
        ✓ {toast}
      </div>

      {/* SHEET PRODUTO */}
      <div
        className="fixed inset-0 z-50 transition-opacity duration-200"
        style={{
          background: "rgba(0,0,0,.5)",
          opacity: sheet ? 1 : 0,
          pointerEvents: sheet ? "auto" : "none",
        }}
        onClick={closeSheet}
      />
      {/* A GAVETA FICA EM CIMA DA ÁREA VISÍVEL MEDIDA (--vvh/--vvtop), a
          mesma régua das janelas de montar pedido (RN-062, relato do dono
          com o print do iPhone em 15/10/2026: com o teclado aberto, a sacola
          virava uma tira com o cabeçalho e o botão, e o campo que a cliente
          digitava sumia). Presa em `bottom: var(--kb)`, ela dependia de uma
          CONTA a partir do innerHeight que o iPhone muda sozinho; aqui o
          contêiner É a área que o navegador diz estar visível. */}
      <div
        className="fixed inset-x-0 top-0 z-[60] flex items-end justify-center pointer-events-none"
        style={{ height: "var(--vvh, 100dvh)", transform: "translateY(var(--vvtop, 0px))" }}
      >
      <section
        role="dialog"
        aria-modal="true"
        className="relative w-full mx-auto flex flex-col max-w-[680px] transition-transform duration-300"
        style={{
          background: T.bg,
          borderRadius: "22px 22px 0 0",
          maxHeight: "88%",
          boxShadow: "0 -10px 40px rgba(0,0,0,.22)",
          // FECHADA É FECHADA (incidente Entre Linhas, 17/08/2026): a
          // gaveta desce a própria altura e some (`visibility`) — nada de
          // gaveta invisível pendurada no meio da tela roubando clique.
          transform: sheet ? "translateY(0)" : "translateY(100%)",
          visibility: sheet ? "visible" : "hidden",
          pointerEvents: sheet ? "auto" : "none",
          // `visibility` acompanha a descida: o navegador mantém visível
          // durante a transição e só esconde no fim (não pisca)
          transition: "transform .3s, visibility .3s",
        }}
      >
        {sheet && (
          <>
            <div className="w-[38px] h-1 rounded mx-auto mt-2.5" style={{ background: T.line }} />
            <div className="flex items-center justify-between px-[18px] pt-2 pb-3 border-b" style={{ borderColor: T.line }}>
              <h3 className="font-extrabold text-lg uppercase m-0" style={{ color: T.primary }}>
                {sheet.product.name}
              </h3>
              <button
                onClick={closeSheet}
                aria-label="Fechar"
                className="size-10 rounded-full flex items-center justify-center text-xl shrink-0"
                style={{ background: T.secondary, color: T.primary, border: `1.5px solid ${T.line}` }}
              >
                ✕
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-[18px]">
              {sheet.product.images[0] && (
                <PhotoCarousel
                  key={sheet.key}
                  // a ficha abriu numa COR: as fotos dela vêm primeiro
                  // (nenhuma some — sem etiqueta continua tudo na ordem)
                  images={ordenarFotosDaCor(sheet.product.images, sheet.color)}
                  alt={sheet.product.name}
                  soft={T.soft}
                  line={T.line}
                  primary={T.primary}
                  onView={() =>
                    t({ type: "image_zoom", productId: sheet.product.id, productName: sheet.product.name })
                  }
                />
              )}
              <p className="text-[10px] uppercase font-semibold mt-4 mb-0" style={{ color: T.muted, letterSpacing: ".14em" }}>
                {sheet.product.sku} · {sheet.product.category}
              </p>
              <p className="font-extrabold text-[21px] uppercase mt-1 mb-2.5">{sheet.product.name}</p>
              {!hideColors && (
                <span
                  className="inline-flex items-center gap-2 rounded-[30px] px-3.5 py-[7px] text-[13px] font-bold"
                  style={{ background: T.soft, border: `1px solid ${T.line}`, color: T.primary }}
                >
                  <span className="size-[15px] rounded-full" style={{ background: swatch(sheet.color), border: "1px solid rgba(0,0,0,.2)" }} />
                  Cor: {sheet.color}
                </span>
              )}
              {sheet.product.description && (
                <p className="text-sm font-medium leading-relaxed mt-3.5 mb-1" style={{ color: T.muted }}>
                  {sheet.product.description}
                </p>
              )}
              <p className="text-xl font-extrabold my-3.5" style={{ color: T.primary }}>
                {anuncioDaFolha.varia && (
                  <small className="text-xs font-medium mr-1.5" style={{ color: T.muted }}>
                    a partir de
                  </small>
                )}
                {oferta && anuncioDaFolha.cheio ? (
                  <>
                    <s className="text-sm font-medium mr-2" style={{ color: T.muted }}>
                      {fmt(anuncioDaFolha.cheio)}
                    </s>
                    {fmt(anuncioDaFolha.preco)}{" "}
                    <span
                      className="align-middle ml-1 rounded-full px-2 py-0.5 text-[11px] font-bold"
                      style={{ background: T.primary, color: T.secondary }}
                    >
                      -{oferta.discount}%
                    </span>
                  </>
                ) : (
                  fmt(anuncioDaFolha.preco)
                )}{" "}
                <small className="text-xs font-medium" style={{ color: T.muted }}>/ {sheet.product.unidade.singular}</small>
              </p>
              {/* MÍNIMO SEM PREÇO DE ATACADO (caso clássico de semijoias): a
                  trava existe mesmo assim, então a vitrine precisa dizer —
                  senão a cliente monta a sacola e só descobre ao enviar
                  (revisão 18/08/2026) */}
              {tabela?.mode === "ATACADO" &&
                sheet.product.wholesalePrice <= 0 &&
                sheet.product.minQuantity > 1 && (
                  <p className="text-[12px] font-semibold mt-1.5 m-0" style={{ color: T.muted }}>
                    📦 Mínimo de {contar(sheet.product.minQuantity, sheet.product.unidade)} deste modelo
                  </p>
                )}
              {sheet.product.wholesalePrice > 0 && sheet.product.minQuantity > 1 && (
                <p className="text-xs font-semibold -mt-2 mb-3.5" style={{ color: T.muted }}>
                  💼 Atacado: {atacadoDaFolha.varia ? "desde " : ""}
                  {fmt(atacadoDaFolha.preco)} / {sheet.product.unidade.singular} a partir de {contar(sheet.product.minQuantity, sheet.product.unidade)}
                </p>
              )}
              <p className="text-[11px] uppercase font-bold mb-2.5" style={{ color: T.muted, letterSpacing: ".14em" }}>
                Tamanhos · quantidade
              </p>
              <div className="flex flex-col gap-[9px]">
                {sheet.sizes.map(({ size, disponivel }) => {
                  const atual = draft[size] ?? 0;
                  return (
                    <LinhaDeTamanho
                      key={size}
                      size={size}
                      disponivel={disponivel}
                      qty={atual}
                      cores={T}
                      // o preço do tamanho só aparece quando os tamanhos
                      // desta cor custam diferente (RN-118)
                      preco={anuncioDaFolha.varia ? fmt(precoDoTam(sheet, size)) : undefined}
                      onChange={(proxima) => {
                        t({
                          type: proxima > atual && atual === 0 ? "size_select" : "qty_change",
                          size,
                          qty: proxima,
                          productId: sheet.product.id,
                        });
                        setDraft((d) => ({ ...d, [size]: proxima }));
                      }}
                    />
                  );
                })}
              </div>
            </div>
            <div
              className="border-t px-[18px] pt-3.5"
              style={{ borderColor: T.line, paddingBottom: "calc(16px + env(safe-area-inset-bottom,0))" }}
            >
              <button
                onClick={addToBag}
                disabled={sum(draft) === 0}
                className="w-full rounded-[14px] p-4 text-[15px] font-bold active:scale-[0.985] transition disabled:opacity-40"
                style={{ background: T.primary, color: T.secondary }}
              >
                {sum(draft) === 0
                  ? "Selecione os tamanhos"
                  : `Adicionar ${contar(sum(draft), sheet.product.unidade)} ao pedido`}
              </button>
            </div>
          </>
        )}
      </section>
      </div>

      {/* SHEET SACOLA */}
      <div
        className="fixed inset-0 z-50 transition-opacity duration-200"
        style={{
          background: "rgba(0,0,0,.5)",
          opacity: bagOpen ? 1 : 0,
          pointerEvents: bagOpen ? "auto" : "none",
        }}
        onClick={closeBag}
      />
      {/* A GAVETA FICA EM CIMA DA ÁREA VISÍVEL MEDIDA (--vvh/--vvtop), a
          mesma régua das janelas de montar pedido (RN-062, relato do dono
          com o print do iPhone em 15/10/2026: com o teclado aberto, a sacola
          virava uma tira com o cabeçalho e o botão, e o campo que a cliente
          digitava sumia). Presa em `bottom: var(--kb)`, ela dependia de uma
          CONTA a partir do innerHeight que o iPhone muda sozinho; aqui o
          contêiner É a área que o navegador diz estar visível. */}
      <div
        className="fixed inset-x-0 top-0 z-[60] flex items-end justify-center pointer-events-none"
        style={{ height: "var(--vvh, 100dvh)", transform: "translateY(var(--vvtop, 0px))" }}
      >
      <section
        role="dialog"
        aria-modal="true"
        ref={sacolaRef}
        onFocusCapture={(e) => {
          if (e.target instanceof HTMLInputElement) setDigitandoNaSacola(true);
        }}
        onBlurCapture={soltouCampoDaSacola}
        className="relative w-full mx-auto flex flex-col max-w-[680px] transition-transform duration-300"
        style={{
          background: T.bg,
          borderRadius: "22px 22px 0 0",
          maxHeight: digitandoNaSacola ? "100%" : "88%",
          boxShadow: "0 -10px 40px rgba(0,0,0,.22)",
          // FECHADA É FECHADA (incidente Entre Linhas, 17/08/2026): a
          // gaveta desce a própria altura e some (`visibility`) — nada de
          // gaveta invisível pendurada no meio da tela roubando clique.
          transform: bagOpen ? "translateY(0)" : "translateY(100%)",
          visibility: bagOpen ? "visible" : "hidden",
          pointerEvents: bagOpen ? "auto" : "none",
          // `visibility` acompanha a descida: o navegador mantém visível
          // durante a transição e só esconde no fim (não pisca)
          transition: "transform .3s, visibility .3s",
        }}
      >
        <div className="w-[38px] h-1 rounded mx-auto mt-2.5" style={{ background: T.line }} />
        <div className="flex items-center justify-between px-[18px] pt-2 pb-3 border-b" style={{ borderColor: T.line }}>
          <h3 className="font-extrabold text-lg uppercase m-0" style={{ color: T.primary }}>
            Seu pedido
          </h3>
          <button
            onClick={closeBag}
            aria-label="Fechar"
            className="size-10 rounded-full flex items-center justify-center text-xl shrink-0"
            style={{ background: T.secondary, color: T.primary, border: `1.5px solid ${T.line}` }}
          >
            ✕
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-[18px]">
          {totalPieces === 0 ? (
            <p className="text-center text-sm font-medium py-10" style={{ color: T.muted }}>
              Seu pedido está vazio.
              <br />
              Toque em uma peça para começar.
            </p>
          ) : (
            <>
              {categories.map((cat) => {
                const items = (cardsByCategory.get(cat) ?? []).filter((c) => cart[c.key]);
                if (!items.length) return null;
                return (
                  <div key={cat}>
                    <p className="text-[11px] uppercase font-extrabold mt-3.5 mb-0.5" style={{ color: T.primary, letterSpacing: ".12em" }}>
                      {cat}
                    </p>
                    {items.map((c) => {
                      const sizes = cart[c.key];
                      const q = sum(sizes);
                      return (
                        <div
                          key={c.key}
                          className="flex gap-3 py-[13px]"
                          style={{ borderBottom: `1px dashed ${T.line}` }}
                        >
                          {c.product.images[0] && (() => {
                            // a MESMA foto (e janela) do card, num quadro 3:4
                            // (58 × 77): a sacola mostra o que o card mostrou
                            const foto = imagemDaCor(c.product.images, c.color);
                            return foto ? (
                              <ImagemEnquadrada
                                src={foto.url}
                                enquadramento={foto.enquadramento ?? null}
                                // `self-start`: a foto não estica quando o ajuste de tamanhos abre
                                quadroClassName="w-[58px] rounded-[10px] border shrink-0 self-start"
                                quadroStyle={{ borderColor: T.line, background: T.soft }}
                                alt=""
                                loading="lazy"
                                decoding="async"
                              />
                            ) : null;
                          })()}
                          <div className="flex-1 min-w-0">
                            <p className="font-bold text-sm m-0 flex items-center gap-[7px]">
                              {!hideColors && (
                                <span className="size-[13px] rounded-full shrink-0" style={{ background: swatch(c.color), border: "1px solid rgba(0,0,0,.2)" }} />
                              )}
                              {hideColors ? c.product.name : `${c.product.name} · ${c.color}`}
                            </p>
                            <p className="text-[13px] font-semibold mt-1 m-0">
                              {Object.entries(sizes).map(([t, n], i) => (
                                <span key={t}>
                                  {i > 0 && " · "}
                                  {t}
                                  <span className="font-medium" style={{ color: T.muted }}> ×{n}</span>
                                </span>
                              ))}
                            </p>
                            <div className="flex justify-between items-center mt-[7px]">
                              <span className="font-bold text-sm" style={{ color: T.primary }}>
                                {fmt(valorDoCard(c, sizes))}
                              </span>
                              <span className="flex items-center gap-3.5">
                              <button
                                type="button"
                                aria-expanded={ajustando === c.key}
                                onClick={() => setAjustando((a) => (a === c.key ? null : c.key))}
                                className="text-xs font-bold underline underline-offset-2 py-1"
                                style={{ color: T.primary }}
                              >
                                {ajustando === c.key ? "pronto" : "ajustar tamanhos"}
                              </button>
                              <button
                                onClick={() => {
                                  registrarAjuste();
                                  if (ajustando === c.key) setAjustando(null);
                                  const semEsse = { ...cart };
                                  delete semEsse[c.key];
                                  t({
                                    type: "cart_remove",
                                    productId: c.product.id,
                                    productName: c.product.name,
                                    category: c.product.category,
                                    color: c.color,
                                    qty: q,
                                    value: totalValue - valorDoCard(c, sizes),
                                    meta: { sacola: fotoDaSacola(semEsse) },
                                  });
                                  setCart((prev) => {
                                    const next = { ...prev };
                                    delete next[c.key];
                                    return next;
                                  });
                                }}
                                className="text-xs font-bold underline underline-offset-2 py-1"
                                style={{ color: T.primary }}
                              >
                                remover
                              </button>
                              </span>
                            </div>
                            {ajustando === c.key && (
                              // os tamanhos da peça, um por linha, com − e +:
                              // a MESMA linha da folha da peça (para no
                              // estoque, RN-067). Tamanho esgotado que não
                              // está na sacola não aparece — não há o que fazer
                              <div className="flex flex-col gap-2 mt-2.5" data-testid="ajuste-de-tamanhos">
                                {c.sizes
                                  .filter((sz) => sz.disponivel > 0 || (sizes[sz.size] ?? 0) > 0)
                                  .map((sz) => (
                                    <LinhaDeTamanho
                                      key={sz.size}
                                      size={sz.size}
                                      disponivel={sz.disponivel}
                                      qty={sizes[sz.size] ?? 0}
                                      cores={T}
                                      preco={anuncioDoCard(c).varia ? fmt(precoDoTam(c, sz.size)) : undefined}
                                      onChange={(proxima) => ajustarNaSacola(c, sz.size, proxima)}
                                    />
                                  ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              <div className="mt-4 pt-3.5" style={{ borderTop: `1.5px solid ${T.primary}` }}>
                <div className="flex justify-between text-sm mb-1.5 font-medium" style={{ color: T.muted }}>
                  <span>Total de {unidadeDaLoja.plural}</span>
                  <span>{totalPieces}</span>
                </div>
                <div className="flex justify-between font-extrabold text-lg mt-2">
                  <span>Valor estimado</span>
                  <span>{fmt(totalValue)}</span>
                </div>
              </div>

              <div className="rounded-[14px] p-[15px] mt-[18px]" style={{ background: T.soft }}>
                <p className="text-[11px] uppercase font-bold mb-3 m-0" style={{ color: T.primary, letterSpacing: ".1em" }}>
                  Seus dados
                </p>
                {(
                  [
                    ["nome", "Nome *", "Seu nome"],
                    ["fone", "Telefone *", "(00) 00000-0000"],
                  ] as const
                ).map(([key, label, ph]) => (
                  <div key={key} className="mb-[11px]">
                    <label className="block text-[11px] uppercase font-bold mb-1.5" style={{ color: T.primary, letterSpacing: ".08em" }}>
                      {label}
                    </label>
                    <input
                      value={client[key]}
                      // TELEFONE: teclado de NÚMEROS e máscara. Era o único
                      // campo do sistema sem os dois — a cliente digitava
                      // onze dígitos crus no teclado de letras, e um dígito
                      // errado passava batido (incidente Toque Leve).
                      {...(key === "fone"
                        ? { type: "tel" as const, inputMode: "tel" as const, autoComplete: "tel" }
                        : {})}
                      onChange={(e) => {
                        if (key !== "fone") {
                          const v = e.target.value;
                          setClient((c) => ({ ...c, [key]: v }));
                          return;
                        }
                        // CORRIGIR UM DÍGITO NO MEIO sem o cursor fugir para o
                        // fim: a máscara reescreve o texto todo, e é justamente
                        // no meio que a cliente corrige depois de conferir.
                        const el = e.currentTarget;
                        const cursor = el.selectionStart ?? el.value.length;
                        const digitosAntes = el.value
                          .slice(0, cursor)
                          .replace(/\D/g, "").length;
                        const novo = mascaraTelefoneBR(el.value);
                        setClient((c) => ({ ...c, fone: novo }));
                        requestAnimationFrame(() => {
                          let vistos = 0;
                          let i = 0;
                          while (i < novo.length && vistos < digitosAntes) {
                            if (/\d/.test(novo[i])) vistos++;
                            i++;
                          }
                          try {
                            el.setSelectionRange(i, i);
                          } catch {
                            // navegador antigo: cursor no fim, como era antes
                          }
                        });
                      }}
                      onBlur={() => {
                        // digitou o telefone e parou? já identifica — se
                        // abandonar agora, sabemos quem é para recuperar
                        if (key === "fone" && client.fone.replace(/\D/g, "").length >= 10) {
                          trackerRef.current?.identify(client.fone);
                        }
                      }}
                      onFocus={(e) => {
                        // teclado aberto: centraliza o campo dentro da folha
                        const el = e.currentTarget;
                        setTimeout(
                          () => el.scrollIntoView({ block: "center", behavior: "smooth" }),
                          300
                        );
                      }}
                      placeholder={ph}
                      // 16px: fonte menor faz o iOS dar zoom automático no foco
                      className="w-full rounded-xl border px-3.5 py-[13px] text-[16px] bg-white outline-none"
                      style={{ borderColor: T.line }}
                    />
                  </div>
                ))}
                {/* campos extras escolhidos POR ESTA loja (RN-027) */}
                {formFields.map(({ campo, obrigatorio }) => {
                  const def = CAMPOS_DO_PEDIDO[campo];
                  return (
                    <div key={campo} className="mb-[11px]">
                      <label
                        className="block text-[11px] uppercase font-bold mb-1.5"
                        style={{ color: T.primary, letterSpacing: ".08em" }}
                      >
                        {def.rotulo}
                        {obrigatorio ? " *" : ""}
                      </label>
                      <input
                        value={extras[campo] ?? ""}
                        // CEP no teclado de números (mesma lição do telefone)
                        {...(campo === "CEP"
                          ? { inputMode: "numeric" as const, autoComplete: "postal-code" }
                          : {})}
                        maxLength={def.max}
                        onChange={(e) => {
                          const v = e.target.value;
                          setExtras((x) => ({ ...x, [campo]: v }));
                        }}
                        onFocus={(e) => {
                          // teclado aberto: centraliza o campo dentro da folha
                          const el = e.currentTarget;
                          setTimeout(
                            () => el.scrollIntoView({ block: "center", behavior: "smooth" }),
                            300
                          );
                        }}
                        placeholder={def.exemplo}
                        // 16px: fonte menor faz o iOS dar zoom automático no foco
                        className="w-full rounded-xl border px-3.5 py-[13px] text-[16px] bg-white outline-none"
                        style={{ borderColor: T.line }}
                      />
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
        {totalPieces > 0 && (
          <div
            className="border-t px-[18px] pt-3.5"
            style={{ borderColor: T.line, background: T.bg, paddingBottom: "calc(16px + env(safe-area-inset-bottom,0))" }}
          >
            {minActive && minTarget > 0 && !digitandoNaSacola && (
              <div className="mb-[13px]">
                <p
                  className="flex items-center gap-2 text-[13.5px] font-bold mb-[9px] m-0"
                  style={{ color: minBlocked ? T.primary : "#1F7A4D" }}
                >
                  {minBlocked ? minRemainingLabel : "Tudo certo! Pedido pronto para enviar"}
                </p>
                <div className="h-2 rounded-md overflow-hidden" style={{ background: T.soft }}>
                  <span
                    className="block h-full rounded-md transition-all duration-300"
                    style={{
                      width: `${minProgress}%`,
                      background: minBlocked ? T.primary : "#1F7A4D",
                    }}
                  />
                </div>
                <p className="text-[11px] font-semibold mt-[7px] m-0" style={{ color: T.muted }}>
                  {minStatusLabel}
                </p>
              </div>
            )}
            {erroDoEnvio && (
              <div
                className="mb-2.5 rounded-[14px] px-3.5 py-2.5 text-[12px] leading-snug whitespace-pre-line"
                style={{ background: "#FEE2E2", color: "#991B1B" }}
              >
                {erroDoEnvio}
              </div>
            )}
            {avisoDaSacola && (
              <div
                className="mb-2.5 rounded-[14px] px-3.5 py-2.5 text-[12px] leading-snug"
                style={{ background: "#FEF3C7", color: "#92400E" }}
              >
                {avisoDaSacola}
              </div>
            )}
            {atacadoBloqueado && (
              <div
                className="mb-2.5 rounded-[14px] px-3.5 py-2.5 text-[12px] leading-snug"
                style={{ background: "#FEF3C7", color: "#92400E" }}
              >
                <p className="m-0 font-bold">Quantidade mínima do atacado</p>
                {faltasDoAtacado.map((f) => {
                  // o estoque não alcança o mínimo: o `+` para antes (RN-067)
                  // e sem esta frase a sacola pedia para "completar" o que a
                  // vitrine recusa — beco sem saída (achado da revisão)
                  const semEstoque = avisoDoMinimoSemEstoque(f.minimo, disponivelDoModelo(f.productId));
                  return (
                    <p key={f.productId} className="m-0 mt-0.5">
                      {f.nome}: {f.pedido} de {contar(f.minimo, unidadeDoModelo(f.productId))}
                      {semEstoque && <span className="block font-semibold">{semEstoque}</span>}
                    </p>
                  );
                })}
              </div>
            )}
            {/* CONFERE O NÚMERO ANTES DE MANDAR. É o último instante em que a
                cliente pode ver que errou — depois disso a loja responde num
                número que não existe e a venda morre em silêncio (incidente
                Toque Leve: duas clientes seguidas com o último dígito errado). */}
            {!client.fone.trim().startsWith("+") && celularSemONove(client.fone) && (
              <p className="mb-[11px] text-center text-[12.5px] leading-snug m-0 font-semibold text-red-600">
                Celular tem 9 números depois do DDD — faltou o 9?
                <br />
                Ex.: {mascaraTelefoneBR(celularSemONove(client.fone)!)}
              </p>
            )}
            {client.fone.replace(/\D/g, "").length >= 10 && !digitandoNaSacola && (
              <p
                className="mb-[11px] text-center text-[12.5px] leading-snug m-0"
                style={{ color: T.muted }}
              >
                Vamos responder no WhatsApp{" "}
                <b style={{ color: T.primary }}>{client.fone}</b>
                <br />
                <span className="text-[11.5px]">Confira se está certinho 😉</span>
              </p>
            )}
            <button
              onClick={sendOrder}
              disabled={minBlocked || atacadoBloqueado}
              className="w-full flex items-center justify-center gap-[9px] rounded-[14px] p-4 text-[15px] font-bold active:scale-[0.985] transition disabled:opacity-40"
              style={{ background: T.primary, color: T.secondary }}
            >
              <WaIcon className="size-[19px]" />
              Enviar pedido no WhatsApp
            </button>
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
