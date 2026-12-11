"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlarmClock,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  Info,
  MapPin,
  MonitorPlay,
  PackageCheck,
  Printer,
  Scissors,
  ScanBarcode,
  Search,
  Send,
  Undo2,
  User,
  X,
} from "lucide-react";
import { EmptyState } from "@/components/ui";
import { casaTexto } from "@/lib/busca";
import { brl, dateShort, timeShort } from "@/lib/format";
import {
  contarVisoes,
  diasEsperando,
  nivelDaEspera,
  pagoHoje,
  pertenceAVisao,
  situacaoDaPrevisao,
  somarParaProducao,
  SUGESTOES_DE_TRANSPORTADORA,
  textoDaEspera,
  type Visao,
} from "@/lib/etiquetas/expedicao-regra";
import { ID_DAS_SUGESTOES, PlanoDeEnvio, type Plano } from "./plano-de-envio";
import { PapeisDoEnvio, type Papeis } from "./papeis-do-envio";
import { ModoTvDaProducao } from "./modo-tv-producao";
import { deveAbrirTv } from "@/lib/envios/tv-regra";

export type LinhaDaFila = {
  id: string;
  numero: string;
  cliente: string;
  vendedora: string | null;
  pecas: number;
  status: string;
  pagoEm: string | null;
  emAndamento: { quem: string; desde: string; minha: boolean } | null;
  separadoEm: string | null;
  destino: string | null;
  frete: { valor: number; gratis: boolean };
  previsaoEnvio: string | null;
  transportadora: string | null;
  etiqueta: string | null;
  papeis: Papeis | null;
  naLoja: boolean;
  saiu: boolean;
  /** RN-116 — peças deste pedido passadas para a produção */
  producao: {
    pecas: { variantId: string; rotulo: string; detalhe: string; quantidade: number; desde: string | null; pronta: number }[];
    total: number;
    /** RN-117 — quantas já voltaram prontas e esperam a conferência */
    prontas: number;
    nadaParaSeparar: boolean;
    soFaltaEla: boolean;
  } | null;
};

/**
 * O "pronta" marcado nesta tela vale na hora (RN-117), pela MESMA conta do
 * servidor: a pronta é tudo que a linha tem na produção, e o pedido com peça
 * pronta deixa de ser "só esperar".
 */
function comProntas(l: LinhaDaFila, marcadas: Record<string, boolean>): LinhaDaFila {
  if (!l.producao || !l.producao.pecas.some((p) => `${l.id}|${p.variantId}` in marcadas)) return l;
  const pecas = l.producao.pecas.map((p) => {
    const m = marcadas[`${l.id}|${p.variantId}`];
    return m === undefined ? p : { ...p, pronta: m ? p.quantidade : 0 };
  });
  const prontas = pecas.reduce((t, p) => t + p.pronta, 0);
  return { ...l, producao: { ...l.producao, pecas, prontas, soFaltaEla: prontas === 0 && l.producao.nadaParaSeparar } };
}

/** A cor da espera (RN-115): 2 dias úteis pago e parado é atenção; 3 ou mais, alerta. */
const COR_DA_ESPERA = {
  ok: "text-gray-500",
  atencao: "text-amber-700 bg-amber-50 rounded-full px-2 py-0.5 font-medium",
  alerta: "text-rose-700 bg-rose-50 rounded-full px-2 py-0.5 font-semibold",
} as const;

/** A tarja da esquerda do cartão: diz o estado do pedido antes de qualquer leitura. */
const TARJA = { ok: "bg-gray-200", atencao: "bg-amber-400", alerta: "bg-rose-500", feito: "bg-emerald-500" } as const;

function textoDoFrete(f: LinhaDaFila["frete"]): string | null {
  if (f.gratis) return "frete grátis";
  return f.valor > 0 ? `frete ${brl(f.valor)}` : null;
}

/** Os cartões do topo: cada um é um número E o filtro que abre a lista dele. */
const CARTOES: { visao: Visao; rotulo: string; dica: string; icone: typeof Clock; tom: "neutro" | "atencao" | "alerta" | "feito" }[] = [
  { visao: "separar", rotulo: "A separar", dica: "pagos, esperando o leitor", icone: ScanBarcode, tom: "neutro" },
  { visao: "producao", rotulo: "Para produção", dica: "pedidos com peça na produção", icone: Scissors, tom: "atencao" },
  { visao: "aguardando", rotulo: "Aguardando envio", dica: "separados, falta despachar", icone: PackageCheck, tom: "neutro" },
  { visao: "hoje", rotulo: "Saem hoje", dica: "previsão para hoje ou vencida", icone: CalendarClock, tom: "atencao" },
  { visao: "parados", rotulo: "Parados", dica: "pagos há 2 dias úteis ou mais", icone: AlarmClock, tom: "alerta" },
  { visao: "enviados", rotulo: "Enviados", dica: "separados que já saíram", icone: Send, tom: "feito" },
];

const TITULO: Record<Visao, string> = {
  separar: "A separar",
  producao: "Pedidos com peça na produção",
  aguardando: "Separados — aguardando envio",
  hoje: "Para sair hoje (e os que já passaram da previsão)",
  parados: "Pagos e parados há 2 dias úteis ou mais",
  enviados: "Separados que já saíram — últimos 7 dias",
};

const VAZIO: Record<Visao, { titulo: string; dica: string }> = {
  separar: { titulo: "Nada para separar agora.", dica: "Todo pedido pago que ainda não foi separado aparece aqui, do mais antigo para o mais novo." },
  producao: { titulo: "Nenhuma peça na produção.", dica: "Ao separar, a peça que não tem no estoque pode ser passada para a produção — ela aparece aqui, com o pedido a que pertence." },
  aguardando: { titulo: "Nenhum pacote esperando envio.", dica: "Pedido separado que ainda não foi marcado como enviado aparece aqui." },
  hoje: { titulo: "Nada marcado para sair hoje.", dica: "Marque a previsão de envio em cada pedido e os de hoje aparecem aqui." },
  parados: { titulo: "Nenhum pedido parado. 👏", dica: "Aqui entra o pedido pago há 2 dias úteis ou mais que ainda está na loja." },
  enviados: { titulo: "Nenhum pedido separado saiu nos últimos 7 dias.", dica: "" },
};

/**
 * TELA DE SEPARAÇÃO (RN-060 / RN-115): a fila de pedidos pagos que ainda
 * estão na loja e os separados dos últimos dias. Os cartões do topo são o
 * resumo E o filtro — um toque troca a lista, sem recarregar. Quem está
 * separando aparece no cartão do pedido (duas pessoas não pegam o mesmo sem
 * saber). Toda a equipe entra; a tela mostra só os pedidos que a pessoa
 * enxerga (RN-007).
 */
export function SeparacaoView({
  aSeparar,
  separados,
  cortada,
  aguardandoCortada = false,
  enviadosCortados = false,
  agora: agoraDoServidor,
  atalhoDeCompra,
}: {
  aSeparar: LinhaDaFila[];
  separados: LinhaDaFila[];
  cortada: boolean;
  /** os separados esperando envio passaram do teto da tela */
  aguardandoCortada?: boolean;
  /** os separados que já saíram nos últimos 7 dias passaram do teto da tela */
  enviadosCortados?: boolean;
  /** o instante em que o servidor montou a página: "há X dias" e "sai hoje" saem do mesmo relógio nos dois lados */
  agora: string;
  /** a loja tem o Melhor Envio ligado e a pessoa pode comprar etiqueta: a linha sem etiqueta ganha o atalho */
  atalhoDeCompra: boolean;
}) {
  const [q, setQ] = useState("");
  const [visao, setVisao] = useState<Visao>("separar");
  const [ajuda, setAjuda] = useState(false);
  // o plano gravado nesta tela vale na hora, sem recarregar a fila (RN-115)
  const [planos, setPlanos] = useState<Record<string, Plano>>({});
  const planoDe = (l: LinhaDaFila): Plano => planos[l.id] ?? { previsao: l.previsaoEnvio, transportadora: l.transportadora };
  const router = useRouter();
  const gravou = (id: string) => (p: Plano) => {
    setPlanos((m) => ({ ...m, [id]: p }));
    // a fila guardada pelo navegador (2 min) ainda tem o plano antigo: sem
    // descartá-la, abrir um pedido e voltar mostrava "Definir…" de novo
    router.refresh();
  };
  // MODO TV DA PRODUÇÃO (RN-117): abre pelo botão ou por `?tv=1` (o endereço salvo na TV da parede)
  const [tv, setTv] = useState(false);
  useEffect(() => {
    if (deveAbrirTv(window.location.search)) setTv(true);
  }, []);
  // RN-117 — "pronta" marcado aqui: vale na hora; o servidor confirma e a fila é pedida de novo
  const [marcadas, setMarcadas] = useState<Record<string, boolean>>({});
  // cada linha trava pelo PRÓPRIO pedido em voo: uma chave só deixava "Pronta" e "desfazer" da mesma
  // peça viajarem juntos, e quem chegasse por último decidia (achado da revisão)
  const [emVoo, setEmVoo] = useState<ReadonlySet<string>>(new Set());
  const [erroDaPronta, setErroDaPronta] = useState("");
  // a fila que chega do servidor já traz o que foi marcado: o palpite da tela sai
  // (menos o que ainda está em voo: uma fila pedida ANTES do toque chegaria com o estado velho)
  const emVooAgora = useRef(emVoo);
  emVooAgora.current = emVoo;
  useEffect(() => {
    setMarcadas((m) => Object.fromEntries(Object.entries(m).filter(([k]) => emVooAgora.current.has(k))));
  }, [aSeparar, separados]);
  async function marcarPronta(orderId: string, variantId: string, pronta: boolean) {
    const chave = `${orderId}|${variantId}`;
    if (emVoo.has(chave)) return;
    setErroDaPronta("");
    setEmVoo((v) => new Set(v).add(chave));
    setMarcadas((m) => ({ ...m, [chave]: pronta }));
    const desfazer = (frase: string) => {
      setMarcadas((m) => {
        const { [chave]: _fora, ...resto } = m;
        void _fora;
        return resto;
      });
      setErroDaPronta(frase);
    };
    try {
      const r = await fetch(`/api/etiquetas/separacao/${orderId}/pronta`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variantId, pronta }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        desfazer(r.status === 401 ? "Sua sessão venceu. Entre de novo em outra aba e tente outra vez." : d?.error ?? "Não deu para registrar. Tente de novo.");
      }
    } catch {
      desfazer("Sem conexão: não deu para registrar. Tente de novo.");
    }
    setEmVoo((v) => {
      const resto = new Set(v);
      resto.delete(chave);
      return resto;
    });
    router.refresh();
  }
  // VOLTAR DO PEDIDO MOSTRA A FILA DE AGORA (relato do dono, 11/12/2026: "só
  // depois que aperto F5 atualiza"): o navegador guarda a tela por 2 minutos,
  // e quem separou um pedido e voltou via a fila de antes. Ao abrir (e ao
  // voltar para a aba, no máximo a cada 15 s) a fila é pedida de novo ao
  // servidor; filtro, busca e visão escolhida ficam.
  useEffect(() => {
    let ultima = Date.now();
    router.refresh();
    const aoVoltar = () => {
      if (document.visibilityState !== "visible" || Date.now() - ultima < 15_000) return;
      ultima = Date.now();
      router.refresh();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => document.removeEventListener("visibilitychange", aoVoltar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A TELA FICA ABERTA O DIA INTEIRO NA BANCADA: o relógio parte do servidor
  // (os dois lados desenham igual) e anda sozinho, senão "há 2 dias" e "Sai
  // hoje" ficavam congelados na hora em que a página abriu
  const [agora, setAgora] = useState(agoraDoServidor);
  useEffect(() => {
    const acertar = () => {
      if (document.visibilityState === "visible") setAgora(new Date().toISOString());
    };
    acertar();
    const relogio = setInterval(acertar, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", acertar);
    return () => {
      clearInterval(relogio);
      document.removeEventListener("visibilitychange", acertar);
    };
  }, []);
  const quando = new Date(agora);

  // UMA lista, com o plano que vale AGORA (o gravado nesta tela por cima do
  // que veio do servidor): os cartões e a lista leem a mesma coisa
  const todas = useMemo(() => {
    // as duas listas vêm de consultas separadas: o pedido concluído entre uma
    // e outra chega nas DUAS. Vale a linha já separada (a mais nova), uma vez
    const vistos = new Set(separados.map((l) => l.id));
    return [...aSeparar.filter((l) => !vistos.has(l.id)), ...separados].map((l) => ({
      ...comProntas(l, marcadas),
      previsaoEnvio: planoDe(l).previsao,
      transportadora: planoDe(l).transportadora,
    }));
  }, [aSeparar, separados, planos, marcadas]); // eslint-disable-line react-hooks/exhaustive-deps
  const contagem = useMemo(() => contarVisoes(todas, quando), [todas, agora]); // eslint-disable-line react-hooks/exhaustive-deps
  const busca = q.trim();
  const lista = useMemo(() => {
    const daVisao = todas.filter((l) => pertenceAVisao(l, visao, quando));
    const filtrada = busca
      ? daVisao.filter((l) => casaTexto(`${l.numero} ${l.cliente} ${l.vendedora ?? ""} ${l.destino ?? ""} ${l.transportadora ?? ""} ${l.etiqueta ?? ""}`, busca))
      : daVisao;
    // "saem hoje": quem já passou da previsão vem primeiro
    if (visao === "hoje") return [...filtrada].sort((a, b) => (a.previsaoEnvio ?? "").localeCompare(b.previsaoEnvio ?? ""));
    return filtrada;
  }, [todas, visao, busca, agora]); // eslint-disable-line react-hooks/exhaustive-deps
  // "o próximo" pula o pedido que uma COLEGA está separando (abrir o dela
  // faria o primeiro bipe assumir a separação) — o que eu mesma comecei, não
  const aFila = todas.filter((l) => pertenceAVisao(l, "separar", quando));
  const primeiro = aFila.find((l) => !l.emAndamento || l.emAndamento.minha) ?? aFila[0];
  // a fila cortada no teto afeta todo número que sai dela
  // RN-116 — o que a produção precisa fazer, somado por peça (de TODOS os pedidos, sem a busca)
  const paraProducao = useMemo(() => somarParaProducao(todas.filter((l) => pertenceAVisao(l, "producao", quando))), [todas, agora]); // eslint-disable-line react-hooks/exhaustive-deps
  const pecasNaProducao = paraProducao.reduce((s, p) => s + p.quantidade, 0);
  const pecasProntas = paraProducao.reduce((s, p) => s + p.prontas, 0);

  return (
    <div className="space-y-5">
      {tv && <ModoTvDaProducao aoFechar={() => setTv(false)} />}
      {/* O RESUMO É O FILTRO: cada cartão diz quantos e abre a lista dele */}
      <div role="tablist" aria-label="O que mostrar" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {CARTOES.map((c) => {
          const n = contagem[c.visao];
          const ativo = visao === c.visao;
          const Icone = c.icone;
          const aceso = n > 0 && (c.tom === "alerta" || c.tom === "atencao");
          const corDoNumero = aceso ? (c.tom === "alerta" ? "text-rose-600" : "text-amber-700") : "text-slate-900";
          return (
            <button
              key={c.visao}
              type="button"
              role="tab"
              aria-selected={ativo}
              onClick={() => setVisao(c.visao)}
              className={`group flex h-full flex-col justify-start text-left rounded-2xl border px-4 py-3.5 transition duration-200 active:scale-[0.98] outline-none focus-visible:ring-2 focus-visible:ring-brand-400 ${
                ativo
                  ? "bg-white border-brand-400 shadow-pop ring-1 ring-brand-400/40"
                  : "bg-white/60 border-slate-200/70 hover:bg-white hover:border-slate-300/70 hover:shadow-card"
              }`}
            >
              <div className="flex w-full items-center justify-between">
                <span className={`text-[12px] font-medium ${ativo ? "text-brand-700" : "text-gray-500"}`}>{c.rotulo}</span>
                <Icone className={`size-4 ${ativo ? "text-brand-600" : "text-gray-400"}`} />
              </div>
              <div className={`mt-1 text-[28px] leading-none font-semibold tracking-tight tabular-nums ${corDoNumero}`}>{n}</div>
              <div className="mt-1.5 text-[11px] text-gray-500 leading-snug">{c.dica}</div>
            </button>
          );
        })}
      </div>

      {/* busca e ações */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="relative flex-1">
          <Search className="size-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por pedido, cliente, cidade ou transportadora"
            aria-label="Buscar"
            className="w-full rounded-full border border-slate-200/80 bg-white pl-10 pr-9 py-2.5 text-sm outline-none transition focus:border-brand-400 focus:ring-2 focus:ring-brand-400/20"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Limpar a busca" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700">
              <X className="size-4" />
            </button>
          )}
        </div>
        {primeiro && (
          <Link
            href={`/separacao/${primeiro.id}`}
            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-5 py-2.5 transition active:scale-[0.98]"
          >
            <ScanBarcode className="size-4" />
            Separar o próximo ({primeiro.numero})
          </Link>
        )}
        <a
          href="/folha-de-expedicao"
          target="_blank"
          rel="noopener"
          className="inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-200/80 bg-white hover:bg-gray-50 text-gray-800 text-sm font-medium px-5 py-2.5 transition active:scale-[0.98]"
        >
          <Printer className="size-4" />
          Imprimir folha da expedição
        </a>
        <button
          type="button"
          onClick={() => setAjuda((v) => !v)}
          aria-expanded={ajuda}
          aria-label="Como funciona esta tela"
          className="inline-flex items-center justify-center rounded-full border border-slate-200/80 bg-white hover:bg-gray-50 text-gray-500 size-10 shrink-0 transition"
        >
          <Info className="size-4" />
        </button>
      </div>
      {ajuda && (
        <p className="text-xs text-gray-600 rounded-2xl bg-white border border-slate-200/70 px-4 py-3 motion-safe:animate-fade-up">
          Só entra pedido <b>pago</b> que ainda está na loja. Abra o pedido, bipe cada peça com o leitor e conclua — o pedido vira
          &ldquo;Separação&rdquo; e fica registrado quem separou. Em cada pedido dá para marcar <b>quando o pacote deve sair</b> e{" "}
          <b>por qual transportadora</b>, e imprimir a etiqueta que já foi comprada. A espera conta dias úteis (segunda a sexta). A folha
          impressa sai com o que estiver marcado e com espaço para o resto. Peça que <b>não tem no estoque</b> pode ser passada para a{" "}
          <b>produção</b> na tela do pedido: ela aparece no cartão &ldquo;Para produção&rdquo; e o pedido espera por ela.
        </p>
      )}
      <datalist id={ID_DAS_SUGESTOES}>
        {SUGESTOES_DE_TRANSPORTADORA.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      <section>
        <div className="flex items-baseline justify-between px-1 mb-2.5">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">{TITULO[visao]}</h2>
          <span className="text-xs text-gray-500" aria-live="polite">
            {lista.length} pedido{lista.length === 1 ? "" : "s"}
            {busca && lista.length !== contagem[visao] ? ` de ${contagem[visao]}` : ""}
            {cortada && (visao === "separar" || visao === "producao" || visao === "hoje" || visao === "parados") && <span className="text-amber-700"> · mostrando só os {aSeparar.length} mais antigos</span>}
            {aguardandoCortada && (visao === "aguardando" || visao === "hoje" || visao === "parados") && (
              <span className="text-amber-700"> · há mais separados esperando envio do que a tela mostra (os mais antigos estão aqui)</span>
            )}
            {enviadosCortados && visao === "enviados" && <span className="text-amber-700"> · mostrando só os mais recentes</span>}
          </span>
        </div>
        {/* RN-116 — O QUE PRODUZIR, somado por peça, com os pedidos de cada uma */}
        {visao === "producao" && (
          <div className="mb-3 rounded-2xl border border-violet-200 bg-violet-50/60 px-4 py-3.5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h3 className="text-sm font-semibold text-violet-900 inline-flex items-center gap-1.5">
                <Scissors className="size-4" /> O que produzir: {pecasNaProducao} peça{pecasNaProducao === 1 ? "" : "s"}
                {pecasProntas > 0 && (
                  <span className="font-medium text-emerald-700">
                    · {pecasProntas} pronta{pecasProntas === 1 ? "" : "s"}, falta conferir
                  </span>
                )}
              </h3>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setTv(true)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-gray-900 hover:bg-gray-800 text-white text-xs font-medium px-3.5 py-2 transition active:scale-[0.98]"
                >
                  <MonitorPlay className="size-3.5" /> Modo TV da produção
                </button>
                {paraProducao.length > 0 && (
                  <a
                    href="/folha-de-producao"
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center gap-1.5 rounded-full bg-violet-700 hover:bg-violet-800 text-white text-xs font-medium px-3.5 py-2 transition active:scale-[0.98]"
                  >
                    <Printer className="size-3.5" /> Imprimir lista para a produção
                  </a>
                )}
              </div>
            </div>
            {paraProducao.length === 0 ? (
              <p className="mt-2 text-xs text-violet-900/80">
                Nada para produzir agora. A TV da produção pode ficar aberta: ela se atualiza sozinha quando uma peça entrar na lista.
              </p>
            ) : (
              <p className="mt-1.5 text-xs text-violet-900/80">
                A peça voltou da produção? Toque em <b>Pronta</b> no pedido dela: o pedido volta para &ldquo;A separar&rdquo; e a peça sai da TV.
              </p>
            )}
            {erroDaPronta && (
              <p role="alert" className="mt-2 text-xs font-medium text-rose-700">
                {erroDaPronta}
              </p>
            )}
            <ul className="mt-2.5 divide-y divide-violet-200/70">
              {paraProducao.map((p) => (
                <li key={p.chave} className="py-2.5 flex items-start gap-3">
                  <span
                    className={`shrink-0 min-w-9 text-center rounded-lg border text-sm font-semibold tabular-nums px-1.5 py-0.5 ${
                      p.quantidade > 0 ? "bg-white border-violet-200 text-violet-900" : "bg-emerald-50 border-emerald-200 text-emerald-700"
                    }`}
                  >
                    {p.quantidade > 0 ? `${p.quantidade}×` : "✓"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-900">
                      {p.rotulo} {p.detalhe && <span className="font-normal text-slate-600">· {p.detalhe}</span>}
                    </div>
                    <ul className="mt-1 space-y-1">
                      {p.pedidos.map((o) => {
                        const chave = `${o.id}|${p.chave}`;
                        // pronta só quando TUDO que o pedido tem na produção voltou; em parte, o botão continua
                        const pronta = o.pronta >= o.quantidade;
                        return (
                          <li key={o.id} className="flex items-center gap-2 flex-wrap text-xs">
                            <Link href={`/separacao/${o.id}`} className="hover:underline text-violet-800">
                              {o.numero} {o.cliente} ({o.quantidade})
                            </Link>
                            {!pronta && o.pronta > 0 && (
                              <span className="text-emerald-700 font-medium">
                                {o.pronta} de {o.quantidade} já pronta{o.pronta === 1 ? "" : "s"}
                              </span>
                            )}
                            {pronta ? (
                              <>
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 font-medium px-2 py-0.5">
                                  <CheckCircle2 className="size-3" /> pronta — conferir no pedido
                                </span>
                                <button
                                  type="button"
                                  disabled={emVoo.has(chave)}
                                  onClick={() => marcarPronta(o.id, p.chave, false)}
                                  aria-label={`Desfazer pronta: ${p.rotulo} ${p.detalhe} do pedido ${o.numero}`}
                                  className="inline-flex items-center gap-1 text-gray-500 hover:text-gray-800 disabled:opacity-50"
                                >
                                  <Undo2 className="size-3" /> desfazer
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={emVoo.has(chave)}
                                onClick={() => marcarPronta(o.id, p.chave, true)}
                                aria-label={`Marcar como pronta: ${p.rotulo} ${p.detalhe} do pedido ${o.numero}`}
                                className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-white hover:bg-emerald-600 hover:text-white hover:border-emerald-600 text-emerald-700 font-semibold px-2.5 py-1 transition active:scale-[0.97] disabled:opacity-50"
                              >
                                <CheckCircle2 className="size-3.5" /> Pronta
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        {lista.length === 0 ? (
          <div className="rounded-2xl border border-slate-200/70 bg-white">
            <EmptyState
              icon={<CheckCircle2 />}
              title={busca ? "Nenhum pedido bate com a busca." : VAZIO[visao].titulo}
              hint={busca ? undefined : VAZIO[visao].dica || undefined}
            />
          </div>
        ) : (
          // a `key` com a visão faz a lista entrar de novo a cada troca de cartão
          <ul key={visao} className="space-y-2.5">
            {lista.map((l, i) => {
              const dias = diasEsperando(l.pagoEm, quando);
              const nivel = nivelDaEspera(dias);
              const espera = textoDaEspera(dias, pagoHoje(l.pagoEm, quando));
              const frete = textoDoFrete(l.frete);
              const separado = Boolean(l.separadoEm);
              const vencida = l.naLoja && situacaoDaPrevisao(l.previsaoEnvio, quando) === "vencida";
              const tarja = l.saiu ? TARJA.feito : vencida ? TARJA.alerta : separado && nivel === "ok" ? TARJA.feito : TARJA[nivel];
              return (
                <li
                  key={l.id}
                  style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}
                  className="relative overflow-hidden rounded-2xl border border-slate-200/70 bg-white shadow-card transition duration-200 hover:shadow-pop hover:border-slate-300/70 motion-safe:animate-fade-up"
                >
                  <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${tarja}`} />
                  <div className="pl-5 pr-4 py-3.5">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[15px] font-semibold tracking-tight tabular-nums text-slate-900">{l.numero}</span>
                          <span className="text-[15px] text-slate-800 truncate">{l.cliente}</span>
                          {(l.producao?.prontas ?? 0) > 0 ? (
                            <span className="text-[11px] rounded-full bg-emerald-100 text-emerald-800 font-medium px-2 py-0.5">peça pronta — conferir</span>
                          ) : l.producao?.soFaltaEla ? (
                            <span className="text-[11px] rounded-full bg-violet-50 text-violet-700 px-2 py-0.5">aguardando produção</span>
                          ) : separado && l.naLoja ? (
                            <span className="text-[11px] rounded-full bg-amber-50 text-amber-700 px-2 py-0.5">aguardando envio</span>
                          ) : (
                            <span className="text-[11px] rounded-full bg-gray-100 text-gray-600 px-2 py-0.5">{l.status}</span>
                          )}
                        </div>
                        <div className="text-xs text-gray-500 mt-1 flex items-center gap-x-2 gap-y-1 flex-wrap">
                          <span>
                            {l.pecas} peça{l.pecas === 1 ? "" : "s"}
                          </span>
                          {l.pagoEm && <span>· pago em {dateShort(l.pagoEm)}</span>}
                          {l.naLoja && espera && (
                            <span className={`inline-flex items-center gap-1 ${COR_DA_ESPERA[nivel]}`}>
                              <Clock className="size-3" /> {espera}
                            </span>
                          )}
                          {l.separadoEm && (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <CheckCircle2 className="size-3" /> separado em {dateShort(l.separadoEm)} {timeShort(l.separadoEm)}
                            </span>
                          )}
                          {l.destino && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="size-3" /> {l.destino}
                            </span>
                          )}
                          {frete && <span>· {frete}</span>}
                          {l.vendedora && <span>· {l.vendedora}</span>}
                          {l.emAndamento && (
                            <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 rounded-full px-2 py-0.5">
                              <User className="size-3" /> em separação por {l.emAndamento.quem} desde {timeShort(l.emAndamento.desde)}
                            </span>
                          )}
                        </div>
                      </div>
                      {separado && !l.producao ? (
                        <Link
                          href={`/pedidos/${l.id}`}
                          className="shrink-0 inline-flex items-center gap-0.5 rounded-full text-xs font-medium text-brand-700 hover:bg-brand-50 px-3 py-1.5 transition"
                        >
                          Ver pedido <ChevronRight className="size-3.5" />
                        </Link>
                      ) : (
                        <Link
                          href={`/separacao/${l.id}`}
                          className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-brand-50 hover:bg-brand-600 text-brand-700 hover:text-white text-xs font-semibold px-3.5 py-2 transition active:scale-[0.97]"
                        >
                          <ScanBarcode className="size-4" />
                          {(l.producao?.prontas ?? 0) > 0 ? "Conferir a que chegou" : l.producao?.soFaltaEla ? "Chegou? Conferir" : "Separar"}
                        </Link>
                      )}
                    </div>
                    {/* RN-116 — as peças deste pedido que estão na produção, sempre à vista */}
                    {l.producao && l.producao.total > l.producao.prontas && (
                      <div className="mt-2.5 rounded-xl bg-violet-50 text-violet-900 text-xs px-3 py-2 flex items-start gap-2">
                        <Scissors className="size-3.5 mt-0.5 shrink-0" />
                        <span>
                          <b>Na produção ({l.producao.total - l.producao.prontas}):</b>{" "}
                          {l.producao.pecas
                            .filter((p) => p.quantidade > p.pronta)
                            .map((p) => `${p.quantidade - p.pronta}× ${[p.rotulo, p.detalhe].filter(Boolean).join(" · ")}`)
                            .join("; ")}
                          {l.producao.soFaltaEla ? " — só falta ela para concluir." : l.producao.nadaParaSeparar ? "" : " — ainda há outras peças para separar."}
                        </span>
                      </div>
                    )}
                    {/* RN-117 — a peça que já voltou pronta: falta conferir no pedido */}
                    {l.producao && l.producao.prontas > 0 && (
                      <div className="mt-2.5 rounded-xl bg-emerald-50 text-emerald-900 text-xs px-3 py-2 flex items-start gap-2">
                        <CheckCircle2 className="size-3.5 mt-0.5 shrink-0" />
                        <span>
                          <b>Voltou da produção ({l.producao.prontas}):</b>{" "}
                          {l.producao.pecas
                            .filter((p) => p.pronta > 0)
                            .map((p) => `${p.pronta}× ${[p.rotulo, p.detalhe].filter(Boolean).join(" · ")}`)
                            .join("; ")}{" "}
                          — abra o pedido e confira para concluir.
                        </span>
                      </div>
                    )}
                    {/* o plano só se edita enquanto o pacote está na loja */}
                    {l.naLoja && (
                      <PlanoDeEnvio
                        orderId={l.id}
                        numero={l.numero}
                        plano={{ previsao: l.previsaoEnvio, transportadora: l.transportadora }}
                        etiqueta={l.etiqueta}
                        agora={agora}
                        aoGravar={gravou(l.id)}
                      />
                    )}
                    {/* a etiqueta comprada se imprime (e reimprime) também depois que o pacote saiu */}
                    <PapeisDoEnvio orderId={l.id} papeis={l.papeis} atalhoDeCompra={atalhoDeCompra && l.naLoja} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
