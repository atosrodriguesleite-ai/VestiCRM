"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BellRing, CheckCircle2, Maximize2, X, Zap } from "lucide-react";
import {
  avisoDaFalhaDaProducao,
  avisoDaPeca,
  chavesDeChegada,
  chegadasNaProducao,
  dicasParaGanharTempo,
  nomeCurto,
  paginarFila,
  PESO_DO_CABECALHO,
  tempoNaLista,
  type Chegada,
  type LinhaDoPedidoNaTv,
  type PecaDaTv,
  type PedidoDaTv,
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
 * que foi; a lista que não cabe vira páginas que se revezam; e a tela pede
 * ao aparelho para não apagar.
 *
 * Redesenho de 11/12/2026 (pedido do dono, com a referência dele): fila
 * NUMERADA POR PEDIDO (cada pedido é um bloco, com as peças dele juntas —
 * quem costura fecha um pedido de cada vez), por ordem de chegada do pedido
 * na produção; o painel "Para ganhar tempo" (só
 * sugestão: não mexe na ordem); o nome da cliente ao lado do
 * pedido; e, quando CHEGA pedido, um aviso cai do topo e a moldura da tela
 * muda de cor por alguns segundos. Chapado, sem brilho nem degradê.
 */

type Peca = PecaDaTv & { hex: string | null };
type LinhaDaFila = LinhaDoPedidoNaTv & { hex: string | null };
type Pedido = Omit<PedidoDaTv, "linhas"> & { linhas: LinhaDaFila[] };
type Dados = { loja: string; agora: string; placar: PlacarDaProducao; pecas: Peca[]; fila: Pedido[]; cortada?: boolean };

const INTERVALO_MS = 20_000;
const MS_POR_PAGINA = 12_000;
/** por quanto tempo a linha que acabou de entrar fica marcada como NOVO */
const MS_DE_NOVO = 120_000;
/** por quanto tempo o alerta de pedido novo fica na tela, com a moldura acesa */
export const MS_DO_ALERTA = 10_000;

export function ModoTvDaProducao({ aoFechar }: { aoFechar: () => void }) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState("");
  const [desde, setDesde] = useState(Date.now());
  const [novas, setNovas] = useState<Record<string, number>>({});
  const [alerta, setAlerta] = useState<{ chegadas: Chegada[]; vez: number } | null>(null);
  const [pagina, setPagina] = useState(0);
  const [cabe, setCabe] = useState(6);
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
      // CHEGOU PEDIDO: o que apareceu desde a última leitura, por pedido (a
      // primeira leitura não é chegada — a TV acabou de ligar)
      const chegadas = chegadasNaProducao(vistas.current, d.pecas);
      vistas.current = chavesDeChegada(d.pecas);
      const agora = Date.now();
      setNovas((m) => {
        const vivas = Object.fromEntries(Object.entries(m).filter(([, t]) => agora - t < MS_DE_NOVO));
        // a chave é a da linha da fila: a peça DAQUELE pedido
        for (const c of chegadas) for (const l of c.linhas) vivas[`${l.chave}|${c.numero}`] = agora;
        return vivas;
      });
      if (chegadas.length > 0) setAlerta({ chegadas, vez: agora });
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

  // o alerta some sozinho; um pedido que chega no meio de outro reinicia a contagem
  useEffect(() => {
    if (!alerta) return;
    const t = setTimeout(() => setAlerta(null), MS_DO_ALERTA);
    return () => clearTimeout(t);
  }, [alerta]);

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

  // QUANTAS LINHAS CABEM: medido na área de verdade (a TV, o monitor e o
  // celular têm proporções diferentes); o que não cabe vira outra página
  useEffect(() => {
    const el = area.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const medir = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      const alvo = Math.max(60, Math.min(112, window.innerHeight * 0.08));
      setCabe(Math.max(2, Math.floor((height + 8) / (alvo + 8))));
    };
    medir();
    const o = new ResizeObserver(medir);
    o.observe(el);
    return () => o.disconnect();
  }, [dados === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const pecas = dados?.pecas ?? [];
  const dicas = useMemo(() => dicasParaGanharTempo(pecas), [pecas]);
  const fila = dados?.fila ?? [];
  // um bloco por pedido; o que não cabe vira outra página (o pedido partido repete o cabeçalho)
  const paginasDaFila = useMemo(() => paginarFila(fila, cabe), [fila, cabe]);
  const paginas = Math.max(1, paginasDaFila.length);
  const atual = ((pagina % paginas) + paginas) % paginas;
  const itens = paginasDaFila[atual] ?? [];
  const sobra = cabe - itens.reduce((n, i) => n + (i.tipo === "pedido" ? PESO_DO_CABECALHO : 1), 0);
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
      {/* ---- CHEGOU PEDIDO: a moldura da tela acende e o aviso cai do topo ---- */}
      {alerta && (
        <>
          <div key={`m${alerta.vez}`} className="ptv-moldura" aria-hidden />
          <div key={`a${alerta.vez}`} className="ptv-alerta" role="status">
            <BellRing className="ptv-sino size-[clamp(1.6rem,2.6vw,3.2rem)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[clamp(1rem,1.7vw,2.1rem)] font-extrabold leading-tight tracking-tight">
                {alerta.chegadas.length === 1 ? "Chegou pedido na produção" : `Chegaram ${alerta.chegadas.length} pedidos na produção`}
              </p>
              {alerta.chegadas.slice(0, 3).map((c) => (
                <p key={c.numero} className="truncate text-[clamp(0.85rem,1.25vw,1.5rem)] font-semibold">
                  {c.numero} · {nomeCurto(c.cliente)}
                  <span className="font-normal opacity-80">
                    {" "}
                    · {c.pecas} peça{c.pecas === 1 ? "" : "s"}
                    {c.linhas.length === 1 ? `: ${c.linhas[0].texto.replace(/^\d+× /, "")}` : ""}
                  </span>
                </p>
              ))}
              {alerta.chegadas.length > 3 && <p className="text-[clamp(0.75rem,1vw,1.2rem)] opacity-80">e mais {alerta.chegadas.length - 3}</p>}
            </div>
          </div>
        </>
      )}

      {/* ---- topo: o que é, ao vivo, o placar numa linha, relógio --------- */}
      <header className="flex items-center gap-[1.6vw] px-[2vw] pt-[1.8vh]">
        <div className="min-w-0 shrink-0">
          <p className="truncate text-[clamp(1.2rem,2.1vw,2.5rem)] font-extrabold leading-none tracking-tight">
            Produção
            {dados?.loja ? <span className="font-medium text-[var(--ptv-suave)]"> · {dados.loja}</span> : null}
          </p>
          {/* o leitor de tela anuncia só a FALHA, nunca os segundos do "atualizado há" (régua da RN-088) */}
          <p className="mt-[0.5vh] text-[clamp(0.68rem,0.9vw,1.05rem)] text-[var(--ptv-suave)]">
            <span aria-live="polite">{erro ? <span className="font-semibold text-[var(--ptv-atencao)]">⚠ {erro}. Mostrando a última lista</span> : null}</span>
            {erro ? null : (
              <>
                <span className="ptv-vivo me-1.5 inline-block size-[0.6em] rounded-full bg-[var(--ptv-ok)] align-middle" />
                ao vivo · atualizado <Atualizado desde={desde} />
              </>
            )}
          </p>
        </div>

        <div className="ms-auto hidden items-stretch gap-[0.8vw] md:flex">
          <Numero rotulo="para fazer" valor={placar?.pecas} />
          <Numero rotulo="pedidos" valor={placar?.pedidos} />
          <Numero rotulo="com pressa" valor={placar?.urgentes} cor="var(--ptv-alerta)" apagado={!placar?.urgentes} />
          <Numero rotulo="prontas" valor={placar?.prontas} cor="var(--ptv-ok)" apagado={!placar?.prontas} />
        </div>

        <div className="ms-auto flex items-center gap-3 md:ms-0">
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

      {/* no celular o placar não cabe no topo: vai numa linha própria */}
      <div className="grid grid-cols-4 gap-2 px-[2vw] pt-[1.4vh] md:hidden">
        <Numero rotulo="para fazer" valor={placar?.pecas} />
        <Numero rotulo="pedidos" valor={placar?.pedidos} />
        <Numero rotulo="com pressa" valor={placar?.urgentes} cor="var(--ptv-alerta)" apagado={!placar?.urgentes} />
        <Numero rotulo="prontas" valor={placar?.prontas} cor="var(--ptv-ok)" apagado={!placar?.prontas} />
      </div>

      {/* ---- a fila (por pedido, na ordem de chegada) e o painel "Para ganhar tempo" ---- */}
      <div className="flex min-h-0 flex-1 gap-[1.4vw] px-[2vw] py-[1.8vh]">
        <div ref={area} className="min-h-0 min-w-0 flex-1">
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
            <ol key={atual} className="flex h-full flex-col gap-[8px]">
              {itens.map((item, i) =>
                item.tipo === "pedido" ? (
                  <Cabecalho key={`p${item.pedido.id}`} pedido={item.pedido} posicao={item.posicao} continua={item.continua} ordem={i} agora={agoraDaTela} />
                ) : (
                  <Linha key={item.linha.chave} linha={item.linha as LinhaDaFila} pedido={item.pedido} novo={item.linha.chave in novas} ordem={i} />
                )
              )}
              {/* a página que não enche não estica as linhas: o resto fica vazio */}
              {sobra > 0.05 && <li aria-hidden style={{ flex: `${sobra} 1 0` }} />}
            </ol>
          )}
        </div>

        {pecas.length > 0 && (
          <aside className="ptv-painel hidden w-[clamp(15rem,23vw,30rem)] shrink-0 flex-col gap-[1.2vh] overflow-hidden p-[1.1vw] lg:flex" aria-label="Para ganhar tempo">
            <p className="flex items-center gap-[0.5em] text-[clamp(0.95rem,1.35vw,1.6rem)] font-extrabold tracking-tight">
              <Zap className="size-[1.1em] text-[var(--ptv-acento)]" />
              Para ganhar tempo
            </p>
            {dicas.length === 0 ? (
              <p className="text-[clamp(0.75rem,0.95vw,1.15rem)] leading-snug text-[var(--ptv-suave)]">
                Agora cada peça da fila é de uma cor e de um modelo diferentes. Quando houver peças da mesma cor ou do mesmo modelo, a dica aparece aqui.
              </p>
            ) : (
              dicas.map((d, i) => (
                <div key={`${d.tipo}-${d.titulo}`} className="ptv-dica" data-tipo={d.tipo} style={{ animationDelay: `${i * 90}ms` }}>
                  {d.tipo === "cor-e-modelo" && <p className="mb-[0.3em] text-[clamp(0.55rem,0.7vw,0.85rem)] font-extrabold uppercase tracking-[0.12em] text-[var(--ptv-acento)]">melhor sequência</p>}
                  <p className="text-[clamp(0.85rem,1.15vw,1.4rem)] font-bold leading-tight">{d.titulo}</p>
                  <p className="mt-[0.3em] text-[clamp(0.7rem,0.88vw,1.05rem)] leading-snug text-[var(--ptv-suave)]">{d.texto}</p>
                </div>
              ))
            )}
            <p className="mt-auto text-[clamp(0.62rem,0.78vw,0.95rem)] leading-snug text-[var(--ptv-suave)]">
              A fila segue a <b className="text-[var(--ptv-texto)]">ordem de chegada dos pedidos</b>. Estas são só sugestões para juntar o que usa a mesma linha ou o mesmo molde.
            </p>
          </aside>
        )}
      </div>

      {/* ---- rodapé: páginas e o recado para quem costura ---------------- */}
      <footer className="flex items-center gap-4 px-[2vw] pb-[max(1.6vh,env(safe-area-inset-bottom))] text-[clamp(0.7rem,0.95vw,1.1rem)] text-[var(--ptv-suave)] max-sm:flex-col max-sm:items-start max-sm:gap-1.5">
        {/* no celular o recado QUEBRA a linha (cortado com "…" ninguém lia o fim, relato do dono) */}
        <p className="min-w-0 flex-1 leading-snug sm:truncate">
          {dados?.cortada && <b className="text-[var(--ptv-atencao)]">Lista grande demais: mostrando só os pedidos mais antigos. </b>}
          Terminou uma peça? <b className="text-[var(--ptv-texto)]">Entregue na expedição</b>: ela marca &ldquo;pronta&rdquo; e a peça sai desta tela.
        </p>
        {paginas > 1 && (
          <div className="flex shrink-0 items-center gap-3">
            <span className="tabular-nums">
              página {atual + 1} de {paginas}
            </span>
            <div className="h-1.5 w-[12vw] overflow-hidden rounded-full bg-[var(--ptv-borda)]">
              <div key={`${atual}-${paginas}`} className="ptv-barra h-full w-full rounded-full bg-[var(--ptv-acento)]" style={{ animationDuration: `${MS_POR_PAGINA}ms` }} />
            </div>
          </div>
        )}
      </footer>
    </div>,
    document.body
  );
}

/** O cabeçalho do bloco: a posição do PEDIDO na fila, quem é, quantas peças faltam e a pressa dele. */
function Cabecalho({ pedido: o, posicao, continua, ordem, agora }: { pedido: Pedido | PedidoDaTv; posicao: number; continua: boolean; ordem: number; agora: Date }) {
  const aviso = avisoDaPeca(o);
  const tempo = tempoNaLista(o.desde, agora);
  return (
    <li
      className="ptv-pedido flex min-h-0 items-center gap-[0.9vw] ps-[0.3vw]"
      data-tom={aviso?.tom ?? "ok"}
      style={{ flex: `${PESO_DO_CABECALHO} 1 0`, animationDelay: `${Math.min(ordem, 11) * 55}ms` }}
    >
      <span className="ptv-posicao shrink-0 text-[clamp(0.8rem,1.1vw,1.35rem)]">{posicao}</span>
      <p className="min-w-0 truncate text-[clamp(0.95rem,1.45vw,1.8rem)] font-extrabold leading-none tracking-tight">
        {/* no celular a palavra "Pedido" comia o nome da cliente: lá fica só o número */}
        <span className="font-semibold text-[var(--ptv-suave)] max-sm:hidden">Pedido </span>
        <span className="tabular-nums">{o.numero}</span>
        <span className="text-[var(--ptv-suave)]"> · </span>
        {nomeCurto(o.cliente)}
      </p>
      <span className="shrink-0 text-[clamp(0.7rem,0.95vw,1.15rem)] font-semibold text-[var(--ptv-suave)]">
        {o.pecas} peça{o.pecas === 1 ? "" : "s"}
        {continua ? " · continua" : ""}
      </span>
      {aviso && (
        <span className="ptv-selo shrink-0 text-[clamp(0.55rem,0.72vw,0.88rem)]" data-tom={aviso.tom}>
          {aviso.texto}
        </span>
      )}
      {tempo && <span className="ms-auto hidden shrink-0 text-[clamp(0.65rem,0.85vw,1.05rem)] text-[var(--ptv-suave)] md:inline">{tempo}</span>}
    </li>
  );
}

/** Uma peça do pedido: quantas fazer, o modelo, a cor, e o tamanho grande na ponta. */
function Linha({ linha: l, pedido, novo, ordem }: { linha: LinhaDaFila; pedido: Pedido | PedidoDaTv; novo: boolean; ordem: number }) {
  const aviso = avisoDaPeca(pedido);
  return (
    <li
      className="ptv-linha flex min-h-0 items-center gap-[1.1vw] pe-[1vw] ps-[1.6vw]"
      data-tom={aviso?.tom ?? "ok"}
      data-novo={novo ? "1" : undefined}
      style={{ flex: "1 1 0", animationDelay: `${Math.min(ordem, 11) * 55}ms`, ["--ptv-cor" as string]: l.hex ?? "#5b606c" }}
    >
      {/* quantas fazer: o número que se lê do outro lado da sala */}
      <span className="w-[2.3em] shrink-0 text-right text-[clamp(1.6rem,2.9vw,3.6rem)] font-extrabold leading-none tabular-nums tracking-tight" aria-label={`${l.quantidade} ${l.quantidade === 1 ? "peça" : "peças"}`}>
        {l.quantidade}
        <span className="text-[0.5em] font-bold text-[var(--ptv-suave)]">×</span>
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-[0.7vw]">
          <p className="min-w-0 truncate text-[clamp(1.05rem,1.75vw,2.15rem)] font-extrabold leading-tight tracking-tight">{l.modelo || "Peça"}</p>
          {novo && (
            <span className="ptv-selo shrink-0 text-[clamp(0.55rem,0.72vw,0.88rem)]" data-tom="novo">
              NOVO
            </span>
          )}
        </div>
        {l.cor && (
          <p className="mt-[0.25vh] flex items-center gap-[0.45em] truncate text-[clamp(0.72rem,1.02vw,1.25rem)]">
            <span className="inline-block size-[0.85em] shrink-0 rounded-full border border-white/45" style={{ background: l.hex ?? "#5b606c" }} aria-hidden />
            <b className="min-w-0 truncate font-bold">{l.cor}</b>
          </p>
        )}
      </div>

      {/* o tamanho, grande: é o que mais se erra na costura */}
      {l.tamanho && (
        <div
          className="ptv-tamanho h-[76%] max-h-[5.4rem] min-w-[clamp(2.8rem,4.6vw,5.4rem)] shrink-0 px-[0.6vw]"
          style={{ fontSize: l.tamanho.length > 3 ? "clamp(0.85rem,1.3vw,1.6rem)" : "clamp(1.3rem,2.3vw,2.8rem)" }}
          aria-label={`tamanho ${l.tamanho}`}
        >
          {l.tamanho}
        </div>
      )}
    </li>
  );
}

function Numero({ rotulo, valor, cor, apagado }: { rotulo: string; valor: number | undefined; cor?: string; apagado?: boolean }) {
  const mostrado = useContagem(valor);
  return (
    <div className="ptv-painel flex items-baseline gap-[0.5em] px-[0.9vw] py-[0.8vh] max-md:flex-col max-md:items-start max-md:gap-0 max-md:px-2">
      <span className="text-[clamp(1.4rem,2.5vw,3.1rem)] font-extrabold leading-none tabular-nums tracking-tight" style={{ color: apagado ? "var(--ptv-apagado)" : (cor ?? "var(--ptv-texto)") }}>
        {mostrado ?? "—"}
      </span>
      <span className="truncate text-[clamp(0.6rem,0.82vw,1rem)] font-semibold text-[var(--ptv-suave)]">{rotulo}</span>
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
