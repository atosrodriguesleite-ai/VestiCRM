"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, MapPin, Printer, ScanBarcode, Search, User } from "lucide-react";
import { Card, EmptyState } from "@/components/ui";
import { casaTexto } from "@/lib/busca";
import { brl, dateShort, timeShort } from "@/lib/format";
import { diasEsperando, nivelDaEspera, pagoHoje, SUGESTOES_DE_TRANSPORTADORA, textoDaEspera } from "@/lib/etiquetas/expedicao-regra";
import { ID_DAS_SUGESTOES, PlanoDeEnvio, type Plano } from "./plano-de-envio";

export type LinhaDaFila = {
  id: string;
  numero: string;
  cliente: string;
  vendedora: string | null;
  pecas: number;
  status: string;
  pagoEm: string | null;
  emAndamento: { quem: string; desde: string } | null;
  separadoEm: string | null;
  destino: string | null;
  frete: { valor: number; gratis: boolean };
  previsaoEnvio: string | null;
  transportadora: string | null;
  etiqueta: string | null;
  naLoja: boolean;
};

/** A cor da espera (RN-115): 2 dias pago e parado é atenção; 3 ou mais, alerta. */
const COR_DA_ESPERA = {
  ok: "text-gray-500",
  atencao: "text-amber-800 bg-amber-50 rounded-full px-2 py-0.5 font-medium",
  alerta: "text-red-700 bg-red-50 rounded-full px-2 py-0.5 font-semibold",
} as const;

function textoDoFrete(f: LinhaDaFila["frete"]): string | null {
  if (f.gratis) return "frete grátis";
  return f.valor > 0 ? `frete ${brl(f.valor)}` : null;
}

/**
 * ABA SEPARAÇÃO (RN-060): a fila de pedidos pagos que ainda não foram
 * separados, do mais antigo para o mais novo, e os separados nos últimos
 * dias. Quem está separando aparece na linha — duas pessoas não pegam o
 * mesmo pedido sem saber. Toda a equipe entra; a tela mostra só os pedidos
 * que a pessoa enxerga (RN-007).
 */
export function SeparacaoView({
  aSeparar,
  separados,
  cortada,
  agora: agoraDoServidor,
}: {
  aSeparar: LinhaDaFila[];
  separados: LinhaDaFila[];
  cortada: boolean;
  /** o instante em que o servidor montou a página: "há X dias" e "sai hoje" saem do mesmo relógio nos dois lados */
  agora: string;
}) {
  const [q, setQ] = useState("");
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
  const filtro = (l: LinhaDaFila) => {
    const t = q.trim();
    if (!t) return true;
    return casaTexto(`${l.numero} ${l.cliente} ${l.vendedora ?? ""} ${l.destino ?? ""} ${planoDe(l).transportadora ?? ""}`, t);
  };
  const fila = useMemo(() => aSeparar.filter(filtro), [aSeparar, q, planos]); // eslint-disable-line react-hooks/exhaustive-deps
  const feitos = useMemo(() => separados.filter(filtro), [separados, q, planos]); // eslint-disable-line react-hooks/exhaustive-deps
  const primeiro = fila[0];

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="size-4 text-gray-400 absolute left-3 top-2.5" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Número do pedido, cliente, cidade ou transportadora"
              className="w-full rounded-xl border border-gray-200 pl-9 pr-3 py-2 text-sm outline-none focus:border-brand-400"
            />
          </div>
          {primeiro && (
            <Link
              href={`/separacao/${primeiro.id}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2 transition"
            >
              <ScanBarcode className="size-4" />
              Separar o próximo ({primeiro.numero})
            </Link>
          )}
          <a
            href="/folha-de-expedicao"
            target="_blank"
            rel="noopener"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-gray-800 text-sm font-medium px-4 py-2 transition"
          >
            <Printer className="size-4" />
            Imprimir folha da expedição
          </a>
        </div>
        <p className="text-xs text-gray-500 mt-2">
          Só entra pedido <b>pago</b> que ainda está na loja. Abra o pedido, bipe cada peça com o leitor e conclua — o pedido vira
          &ldquo;Separação&rdquo; e fica registrado quem separou. Em cada linha dá para marcar <b>quando o pacote deve sair</b> e{" "}
          <b>por qual transportadora</b>; a folha impressa sai com o que estiver marcado e com espaço para o resto.
        </p>
        <datalist id={ID_DAS_SUGESTOES}>
          {SUGESTOES_DE_TRANSPORTADORA.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between">
          <h2 className="font-semibold text-sm">A separar</h2>
          <span className="text-xs text-gray-500">
            {fila.length} pedido{fila.length === 1 ? "" : "s"}
            {cortada && <span className="text-amber-700"> · mostrando só os {aSeparar.length} mais antigos</span>}
          </span>
        </div>
        {fila.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 />}
            title={q ? "Nenhum pedido bate com a busca." : "Nada para separar agora."}
            hint={q ? undefined : "Todo pedido pago que ainda não foi separado aparece aqui, do mais antigo para o mais novo."}
          />
        ) : (
          <ul className="divide-y divide-gray-100">
            {fila.map((l) => {
              const dias = diasEsperando(l.pagoEm, quando);
              const espera = textoDaEspera(dias, pagoHoje(l.pagoEm, quando));
              const frete = textoDoFrete(l.frete);
              return (
              <li key={l.id} className="px-5 py-3">
                <Link href={`/separacao/${l.id}`} className="flex items-center gap-3 -mx-2 px-2 py-1 rounded-lg hover:bg-gray-50 transition">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm">{l.numero}</span>
                      <span className="text-sm text-gray-700 truncate">{l.cliente}</span>
                      <span className="text-[11px] rounded-full bg-gray-100 text-gray-600 px-2 py-0.5">{l.status}</span>
                    </div>
                    <div className="text-xs text-gray-500 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>{l.pecas} peça{l.pecas === 1 ? "" : "s"}</span>
                      {l.pagoEm && <span>· pago em {dateShort(l.pagoEm)}</span>}
                      {espera && (
                        <span className={`inline-flex items-center gap-1 ${COR_DA_ESPERA[nivelDaEspera(dias)]}`}>
                          <Clock className="size-3" /> {espera}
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
                  <ScanBarcode className="size-5 text-brand-600 shrink-0" />
                </Link>
                <PlanoDeEnvio orderId={l.id} numero={l.numero} plano={planoDe(l)} etiqueta={l.etiqueta} agora={agora} aoGravar={gravou(l.id)} />
              </li>
              );
            })}
          </ul>
        )}
      </Card>

      {feitos.length > 0 && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between">
            <h2 className="font-semibold text-sm">Separados — aguardando envio e os dos últimos 7 dias</h2>
            <span className="text-xs text-gray-500">{feitos.length}</span>
          </div>
          <ul className="divide-y divide-gray-100">
            {feitos.map((l) => (
              <li key={l.id} className="px-5 py-2.5">
                <div className="flex items-center gap-3">
                  <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                  <div className="min-w-0 flex-1 text-sm">
                    <span className="font-semibold">{l.numero}</span> <span className="text-gray-700">{l.cliente}</span>
                    <span className="text-xs text-gray-500">
                      {" "}· {l.pecas} peça{l.pecas === 1 ? "" : "s"} · separado em {dateShort(l.separadoEm!)} {timeShort(l.separadoEm!)}
                      {l.destino ? ` · ${l.destino}` : ""}
                    </span>
                    {l.naLoja ? (
                      <span className="ml-2 text-[11px] rounded-full bg-amber-50 text-amber-800 px-2 py-0.5">aguardando envio</span>
                    ) : (
                      <span className="ml-2 text-[11px] rounded-full bg-gray-100 text-gray-600 px-2 py-0.5">{l.status}</span>
                    )}
                  </div>
                  <Link href={`/pedidos/${l.id}`} className="text-xs text-brand-700 hover:underline shrink-0">ver pedido</Link>
                </div>
                {/* o plano só se edita enquanto o pacote está na loja */}
                {l.naLoja && (
                  <div className="pl-7">
                    <PlanoDeEnvio orderId={l.id} numero={l.numero} plano={planoDe(l)} etiqueta={l.etiqueta} agora={agora} aoGravar={gravou(l.id)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
