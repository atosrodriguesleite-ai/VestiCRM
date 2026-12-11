"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Maximize2, Scissors, X } from "lucide-react";
import {
  avisoDaFalhaDaProducao,
  avisoDaPeca,
  paginaDaTv,
  pecasNovas,
  tempoNaLista,
  type PecaDaTv,
  type PlacarDaProducao,
} from "@/lib/etiquetas/producao-tv-regra";
import { textoDeAtualizado } from "@/lib/bi/hoje-regra";

/**
 * MODO TV DA PRODUÇÃO (RN-117): a tela cheia que fica na parede da confecção.
 * A produção NÃO usa o sistema (decisão do dono, 11/12/2026) — ela só LÊ
 * esta tela: o que falta fazer, quanto de cada peça, para qual pedido e o
 * que tem pressa. Quem avisa que a peça ficou pronta é a expedição, na tela
 * de Separação; aí a peça some daqui sozinha.
 *
 * Réguas de tela (as do Modo TV dos Envios, RN-104): pede de novo sozinha, só
 * com a aba visível; se um pedido falhar, mantém o último número bom e DIZ o
 * que foi; a lista que não cabe vira páginas que se revezam; a peça que
 * acabou de entrar acende; e a tela pede ao aparelho para não apagar.
 */

type Peca = PecaDaTv & { hex: string | null };
type Dados = { loja: string; agora: string; placar: PlacarDaProducao; pecas: Peca[]; cortada?: boolean };

const INTERVALO_MS = 20_000;
const MS_POR_PAGINA = 12_000;
/** por quanto tempo o cartão que acabou de entrar fica marcado como NOVO */
const MS_DE_NOVO = 120_000;

export function ModoTvDaProducao({ aoFechar }: { aoFechar: () => void }) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState("");
  const [desde, setDesde] = useState(Date.now());
  const [novas, setNovas] = useState<Record<string, number>>({});
  const [pagina, setPagina] = useState(0);
  const [cabe, setCabe] = useState({ colunas: 2, linhas: 4 });
  const raiz = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const vistas = useRef<string[] | null>(null);

  const pedir = useCallback(async () => {
    try {
      const r = await fetch("/api/etiquetas/separacao/producao-tv", { cache: "no-store" });
      if (!r.ok) {
        setErro(avisoDaFalhaDaProducao(r.status));
        return;
      }
      const d = (await r.json()) as Dados;
      const chaves = d.pecas.map((p) => p.chave);
      const chegaram = pecasNovas(vistas.current, chaves);
      vistas.current = chaves;
      const agora = Date.now();
      setNovas((m) => {
        const vivas = Object.fromEntries(Object.entries(m).filter(([, t]) => agora - t < MS_DE_NOVO));
        for (const k of chegaram) vivas[k] = agora;
        return vivas;
      });
      setDados(d);
      setErro("");
      setDesde(agora);
    } catch {
      setErro(avisoDaFalhaDaProducao(null));
    }
  }, []);

  useEffect(() => {
    pedir();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") pedir();
    }, INTERVALO_MS);
    const aoVoltar = () => {
      if (document.visibilityState === "visible") pedir();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [pedir]);

  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.fullscreenElement) aoFechar();
    };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [aoFechar]);

  // A TELA NÃO PODE APAGAR: pede ao aparelho para manter o visor ligado (onde
  // o navegador deixa) e pede de novo ao voltar — o sistema solta sozinho
  // quando a aba some.
  useEffect(() => {
    type Trava = { release: () => Promise<void> };
    let trava: Trava | null = null;
    let fechou = false;
    const pedirTrava = async () => {
      const nav = navigator as Navigator & { wakeLock?: { request: (tipo: "screen") => Promise<Trava> } };
      if (fechou || document.visibilityState !== "visible" || !nav.wakeLock) return;
      try {
        const nova = await nav.wakeLock.request("screen");
        // a TV fechou enquanto o aparelho respondia: solta na hora, senão o visor ficava preso ligado
        if (fechou) nova.release().catch(() => {});
        else trava = nova;
      } catch {
        /* o aparelho recusou (bateria fraca, navegador antigo): a TV segue, só pode apagar */
      }
    };
    pedirTrava();
    document.addEventListener("visibilitychange", pedirTrava);
    return () => {
      fechou = true;
      document.removeEventListener("visibilitychange", pedirTrava);
      trava?.release().catch(() => {});
    };
  }, []);

  // QUANTOS CARTÕES CABEM: medido na área de verdade (a TV, o monitor e o
  // celular têm proporções diferentes); o que não cabe vira outra página
  useEffect(() => {
    const el = area.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const medir = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      const colunas = width >= 1500 ? 3 : width >= 820 ? 2 : 1;
      const alvo = Math.max(132, Math.min(250, window.innerHeight * 0.19));
      const linhas = Math.max(1, Math.floor((height + 14) / (alvo + 14)));
      setCabe((c) => (c.colunas === colunas && c.linhas === linhas ? c : { colunas, linhas }));
    };
    medir();
    const o = new ResizeObserver(medir);
    o.observe(el);
    return () => o.disconnect();
  }, [dados === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const pecas = dados?.pecas ?? [];
  const { paginas, pagina: atual, fatia } = useMemo(
    () => paginaDaTv(pecas, cabe.colunas * cabe.linhas, pagina),
    [pecas, cabe, pagina]
  );
  useEffect(() => {
    if (paginas <= 1) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setPagina((p) => p + 1);
    }, MS_POR_PAGINA);
    return () => clearInterval(t);
  }, [paginas]);

  const telaCheia = () => {
    const el = raiz.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  const placar = dados?.placar;
  const agoraDaTela = new Date(desde);

  // Portal para o <body>: dentro do <main> do app (que anima com transform)
  // o `fixed` vira relativo a ele (a lição do Modo TV dos Envios)
  return createPortal(
    <div ref={raiz} className="ptv-raiz fixed inset-0 z-[70] flex flex-col overflow-hidden" role="dialog" aria-label="Modo TV da produção">
      <div className="ptv-grade" aria-hidden />

      {/* ---- topo: o que é, ao vivo, relógio ------------------------- */}
      <header className="relative flex items-center gap-4 px-[2.2vw] pt-[1.6vh]">
        <div className="grid size-[clamp(2.6rem,4.2vw,4.5rem)] shrink-0 place-items-center rounded-2xl border border-[var(--ptv-borda)] bg-[var(--ptv-painel)] text-[var(--ptv-luz)]">
          <Scissors className="size-1/2" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-[clamp(1.2rem,2.4vw,2.8rem)] font-extrabold leading-tight tracking-tight">
            Produção
            {dados?.loja ? <span className="font-semibold text-[var(--ptv-suave)]"> · {dados.loja}</span> : null}
          </p>
          {/* o leitor de tela anuncia só a FALHA, nunca os segundos do "atualizado há" (régua da RN-088) */}
          <p className="text-[clamp(0.7rem,1vw,1.1rem)] text-[var(--ptv-suave)]">
            <span aria-live="polite">{erro ? <span className="font-semibold text-[var(--ptv-atencao)]">⚠ {erro} — mostrando a última lista</span> : null}</span>
            {erro ? null : (
              <>
                <span className="ptv-vivo me-1.5 inline-block size-[0.6em] rounded-full bg-[var(--ptv-ok)] align-middle" />
                ao vivo · atualizado <Atualizado desde={desde} />
              </>
            )}
          </p>
        </div>
        <div className="ms-auto flex items-center gap-3">
          <Relogio />
          <div className="flex items-center gap-1.5">
            <button onClick={telaCheia} className="ptv-botao" title="Tela cheia" aria-label="Tela cheia">
              <Maximize2 className="size-4" />
            </button>
            <button onClick={aoFechar} className="ptv-botao" title="Fechar (Esc)" aria-label="Fechar o modo TV">
              <X className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {/* ---- placar ---------------------------------------------------- */}
      <div className="relative grid grid-cols-2 gap-[1vw] px-[2.2vw] pt-[1.6vh] lg:grid-cols-4">
        <Numero rotulo="Peças para fazer" valor={placar?.pecas} destaque />
        <Numero rotulo="Pedidos esperando" valor={placar?.pedidos} />
        <Numero rotulo="Com pressa" valor={placar?.urgentes} cor="var(--ptv-alerta)" apagado={!placar?.urgentes} dica="envio para hoje, atrasado ou 3+ dias" />
        <Numero rotulo="Prontas · na conferência" valor={placar?.prontas} cor="var(--ptv-ok)" apagado={!placar?.prontas} />
      </div>

      {/* ---- as peças ---------------------------------------------------- */}
      <div ref={area} className="relative min-h-0 flex-1 px-[2.2vw] py-[1.6vh]">
        {!dados ? (
          <p className="grid h-full place-items-center text-[clamp(1rem,1.6vw,1.8rem)] text-[var(--ptv-suave)]">
            {erro ? "Não deu para carregar a lista." : "Carregando a lista da produção…"}
          </p>
        ) : pecas.length === 0 ? (
          <div className="grid h-full place-items-center text-center">
            <div>
              <CheckCircle2 className="mx-auto size-[clamp(4rem,9vw,10rem)] text-[var(--ptv-ok)]" />
              <p className="mt-4 text-[clamp(1.6rem,3.6vw,4.2rem)] font-extrabold tracking-tight">Tudo em dia</p>
              <p className="mt-1 text-[clamp(0.9rem,1.5vw,1.7rem)] text-[var(--ptv-suave)]">
                Nenhuma peça para produzir agora. Quando a expedição passar uma, ela aparece aqui sozinha.
              </p>
            </div>
          </div>
        ) : (
          <ul
            key={atual}
            className="grid h-full gap-[14px]"
            style={{ gridTemplateColumns: `repeat(${cabe.colunas}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${cabe.linhas}, minmax(0, 1fr))` }}
          >
            {fatia.map((p, i) => (
              <Cartao key={p.chave} peca={p} novo={p.chave in novas} ordem={i} agora={agoraDaTela} />
            ))}
          </ul>
        )}
      </div>

      {/* ---- rodapé: páginas e o recado para quem costura ---------------- */}
      <footer className="relative flex items-center gap-4 px-[2.2vw] pb-[1.6vh] text-[clamp(0.7rem,1vw,1.15rem)] text-[var(--ptv-suave)]">
        <p className="min-w-0 flex-1 truncate">
          {dados?.cortada && <b className="text-[var(--ptv-atencao)]">Lista grande demais: mostrando só os pedidos mais antigos. </b>}
          Terminou uma peça? <b className="text-[var(--ptv-texto)]">Entregue na expedição</b> — ela marca &ldquo;pronta&rdquo; e a peça sai desta tela.
        </p>
        {paginas > 1 && (
          <div className="flex shrink-0 items-center gap-3">
            <span className="tabular-nums">
              página {atual + 1} de {paginas}
            </span>
            <div className="h-1.5 w-[12vw] overflow-hidden rounded-full bg-[var(--ptv-borda)]">
              <div key={`${atual}-${paginas}`} className="ptv-barra h-full w-full rounded-full bg-[var(--ptv-luz)]" style={{ animationDuration: `${MS_POR_PAGINA}ms` }} />
            </div>
          </div>
        )}
      </footer>
    </div>,
    document.body
  );
}

function Cartao({ peca: p, novo, ordem, agora }: { peca: Peca; novo: boolean; ordem: number; agora: Date }) {
  const aviso = avisoDaPeca(p);
  const tempo = tempoNaLista(p.desde, agora);
  return (
    <li
      className="ptv-painel ptv-cartao flex min-h-0 flex-col justify-center gap-[0.9vh] py-[1.1vh] pe-[1.2vw] ps-[1.7vw]"
      data-tom={aviso?.tom ?? "ok"}
      data-novo={novo ? "1" : undefined}
      style={{ animationDelay: `${Math.min(ordem, 11) * 45}ms` }}
    >
      {/* o MODELO na largura toda do cartão: nome cortado na parede não serve para nada */}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[clamp(1.05rem,1.75vw,2.1rem)] font-extrabold leading-tight tracking-tight">{p.modelo || "Peça"}</p>
        {novo && (
          <span className="ptv-selo shrink-0 text-[clamp(0.55rem,0.75vw,0.9rem)]" data-tom="novo">
            NOVO
          </span>
        )}
      </div>

      <div className="flex min-h-0 items-center gap-[1.2vw]">
        {/* quantas fazer: o número que se lê do outro lado da sala */}
        <div className="flex shrink-0 items-baseline gap-[0.5vw]">
          <span className="ptv-numero text-[clamp(2.6rem,5.2vw,6.4rem)]">{p.quantidade}</span>
          <span className="text-[clamp(0.6rem,0.85vw,1rem)] font-semibold uppercase tracking-[0.14em] text-[var(--ptv-suave)]">
            {p.quantidade === 1 ? "peça" : "peças"}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-[0.8vw] gap-y-1">
            {p.cor && (
              <p className="flex min-w-0 items-center gap-[0.5em] text-[clamp(0.95rem,1.5vw,1.8rem)] font-semibold text-[#cfdcff]">
                <span className="inline-block size-[0.95em] shrink-0 rounded-full border border-white/40" style={{ background: p.hex ?? "#8fa3c8" }} aria-hidden />
                <span className="truncate">{p.cor}</span>
              </p>
            )}
            {/* o selo de pressa mora aqui embaixo: na linha do nome ele cortava o modelo */}
            {aviso && (
              <span className="ptv-selo shrink-0 text-[clamp(0.55rem,0.78vw,0.92rem)]" data-tom={aviso.tom}>
                {aviso.texto}
              </span>
            )}
          </div>
          <p className="mt-[0.5vh] line-clamp-2 text-[clamp(0.68rem,0.95vw,1.1rem)] text-[var(--ptv-suave)]">
            {p.pedidos.length === 1 ? "pedido " : "pedidos "}
            {p.pedidos.slice(0, 4).map((o, k) => (
              <span key={o.numero} className="font-semibold tabular-nums text-[var(--ptv-texto)]">
                {k > 0 && <span className="font-normal text-[var(--ptv-suave)]">, </span>}
                {o.numero}
                {p.pedidos.length > 1 && <span className="font-normal text-[var(--ptv-suave)]"> ×{o.quantidade}</span>}
              </span>
            ))}
            {p.pedidos.length > 4 && ` e mais ${p.pedidos.length - 4}`}
            {tempo && <span className="hidden sm:inline"> · {tempo}</span>}
          </p>
        </div>

        {/* o tamanho, grande: é o que mais se erra na costura */}
        {p.tamanho && (
          <div
            className="ptv-tamanho h-[clamp(3rem,5.6vw,6.6rem)] min-w-[clamp(3rem,5.6vw,6.6rem)] shrink-0 px-[0.6vw]"
            style={{ fontSize: p.tamanho.length > 3 ? "clamp(0.95rem,1.7vw,2rem)" : "clamp(1.5rem,3vw,3.6rem)" }}
            aria-label={`tamanho ${p.tamanho}`}
          >
            {p.tamanho}
          </div>
        )}
      </div>
    </li>
  );
}

function Numero({
  rotulo,
  valor,
  cor,
  apagado,
  destaque,
  dica,
}: {
  rotulo: string;
  valor: number | undefined;
  cor?: string;
  apagado?: boolean;
  destaque?: boolean;
  dica?: string;
}) {
  const mostrado = useContagem(valor);
  return (
    <div className="ptv-painel px-[1.3vw] py-[1.1vh]">
      <p className="truncate text-[clamp(0.6rem,0.85vw,1rem)] font-semibold uppercase tracking-[0.14em] text-[var(--ptv-suave)]">{rotulo}</p>
      <p
        className={`font-extrabold leading-none tabular-nums tracking-tight ${destaque ? "ptv-numero text-[clamp(2.2rem,4.6vw,5.6rem)]" : "text-[clamp(1.8rem,3.6vw,4.4rem)]"}`}
        style={destaque ? undefined : { color: apagado ? "#3b4a6b" : (cor ?? "var(--ptv-texto)") }}
      >
        {mostrado ?? "—"}
      </p>
      {dica && <p className="mt-0.5 hidden truncate text-[clamp(0.55rem,0.72vw,0.85rem)] text-[var(--ptv-suave)] lg:block">{dica}</p>}
    </div>
  );
}

/** O número anda até o valor novo em vez de trocar de uma vez (parado com "reduzir movimento"). */
function useContagem(valor: number | undefined): number | undefined {
  const [mostrado, setMostrado] = useState(valor);
  const de = useRef(valor);
  useEffect(() => {
    if (valor === undefined) return;
    const inicio = de.current ?? valor;
    de.current = valor;
    const semMovimento = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (inicio === valor || semMovimento || typeof requestAnimationFrame === "undefined") {
      setMostrado(valor);
      return;
    }
    const t0 = performance.now();
    let quadro = 0;
    const andar = (t: number) => {
      const k = Math.min(1, (t - t0) / 700);
      setMostrado(Math.round(inicio + (valor - inicio) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) quadro = requestAnimationFrame(andar);
    };
    quadro = requestAnimationFrame(andar);
    return () => cancelAnimationFrame(quadro);
  }, [valor]);
  return mostrado;
}

/** o "há N s" com estado próprio: só ele redesenha a cada segundo */
function Atualizado({ desde }: { desde: number }) {
  const [segundos, setSegundos] = useState(0);
  useEffect(() => {
    setSegundos(0);
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setSegundos((Date.now() - desde) / 1000);
    }, 1000);
    return () => clearInterval(t);
  }, [desde]);
  return <>{textoDeAtualizado(segundos)}</>;
}

/** O relógio da parede: hora e dia de São Paulo, andando sozinho. */
function Relogio() {
  const [agora, setAgora] = useState<Date | null>(null);
  useEffect(() => {
    setAgora(new Date());
    const t = setInterval(() => setAgora(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!agora) return null;
  const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(agora);
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit" }).format(agora);
  return (
    <div className="hidden text-right sm:block">
      <p className="text-[clamp(1.4rem,2.8vw,3.4rem)] font-extrabold leading-none tabular-nums tracking-tight">{hora}</p>
      <p className="mt-0.5 text-[clamp(0.65rem,0.9vw,1.05rem)] capitalize text-[var(--ptv-suave)]">{dia.replace(".", "")}</p>
    </div>
  );
}
