"use client";

import { useState } from "react";
import { CalendarClock, Truck } from "lucide-react";
import { diaParaTela, situacaoDaPrevisao, TETO_DA_TRANSPORTADORA } from "@/lib/etiquetas/expedicao-regra";
import { diaSP } from "@/lib/dia";
import { avisoDaRecusa } from "@/lib/sessao";

/** id do <datalist> de sugestões, desenhado UMA vez pela tela da fila */
export const ID_DAS_SUGESTOES = "sugestoes-de-transportadora";

export type Plano = { previsao: string | null; transportadora: string | null };

/**
 * O PLANO DE ENVIO na linha da Separação (RN-115): quando o pacote deve
 * sair e por qual transportadora — quem decide é a expedição, aqui mesmo,
 * sem abrir o pedido. Um toque em qualquer um dos dois abre os dois campos;
 * campo apagado e salvo TIRA a informação. A previsão que venceu com o
 * pedido ainda na loja fica vermelha: é o pacote que prometeram e não saiu.
 */
export function PlanoDeEnvio({
  orderId,
  numero,
  plano,
  etiqueta,
  agora,
  aoGravar,
}: {
  orderId: string;
  numero: string;
  plano: Plano;
  /** etiqueta já comprada ("Correios SEDEX"): é fato, aparece no lugar do plano */
  etiqueta: string | null;
  /** o instante em que a página foi montada (o servidor e o navegador desenham o mesmo dia) */
  agora: string;
  aoGravar: (plano: Plano) => void;
}) {
  const [editando, setEditando] = useState(false);
  const [previsao, setPrevisao] = useState(plano.previsao ?? "");
  const [transportadora, setTransportadora] = useState(plano.transportadora ?? "");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const quando = new Date(agora);

  function abrir() {
    setPrevisao(plano.previsao ?? "");
    setTransportadora(plano.transportadora ?? "");
    setErro(null);
    setEditando(true);
  }

  async function salvar() {
    // SÓ O QUE MUDOU viaja (ausente = "não mexe"): quem troca a transportadora
    // de um pedido com a previsão vencida não reenvia a data antiga, e a aba
    // aberta há horas não desfaz o campo que outra pessoa acabou de mudar
    const corpo: { previsao?: string | null; transportadora?: string | null } = {};
    if ((previsao || null) !== plano.previsao) corpo.previsao = previsao || null;
    if ((transportadora.trim() || null) !== plano.transportadora) corpo.transportadora = transportadora.trim() || null;
    if (Object.keys(corpo).length === 0) {
      setEditando(false);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      const res = await fetch(`/api/etiquetas/separacao/${orderId}/envio`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setErro(avisoDaRecusa(res.status, d, "Não foi possível salvar."));
        return;
      }
      aoGravar({ previsao: d?.previsao ?? null, transportadora: d?.transportadora ?? null });
      setEditando(false);
    } catch {
      setErro("Sem conexão. Nada foi salvo — tente de novo.");
    } finally {
      setSalvando(false);
    }
  }

  if (editando) {
    return (
      <form
        // sem a validação do navegador: a previsão vencida que já está no
        // campo (menor que o `min`) travaria o salvar da transportadora
        noValidate
        className="mt-2 rounded-xl border border-gray-200 bg-gray-50 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void salvar();
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-gray-600">
            <span className="block mb-1 font-medium">Previsão de envio do {numero}</span>
            <input
              type="date"
              value={previsao}
              min={diaSP(quando)}
              onChange={(e) => setPrevisao(e.target.value)}
              className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-800 outline-none focus:border-brand-400"
            />
          </label>
          <label className="text-xs text-gray-600 flex-1 min-w-[180px]">
            <span className="block mb-1 font-medium">Transportadora</span>
            <input
              type="text"
              value={transportadora}
              list={ID_DAS_SUGESTOES}
              maxLength={TETO_DA_TRANSPORTADORA}
              placeholder="Correios, Jadlog, excursão, motoboy…"
              onChange={(e) => setTransportadora(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-800 outline-none focus:border-brand-400"
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={salvando}
              className="rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-3 py-1.5 transition disabled:opacity-50"
            >
              {salvando ? "Salvando…" : "Salvar"}
            </button>
            <button type="button" onClick={() => setEditando(false)} disabled={salvando} className="text-sm text-gray-600 hover:underline">
              Cancelar
            </button>
          </div>
        </div>
        <p className="mt-2 text-[11px] text-gray-500">Para tirar uma informação, apague o campo e salve. Fica registrado no histórico do pedido.</p>
        {erro && (
          <p role="alert" className="mt-2 text-xs text-rose-700">
            {erro}
          </p>
        )}
      </form>
    );
  }

  const situacao = situacaoDaPrevisao(plano.previsao, quando);
  const vazio = "border border-dashed border-gray-300 text-gray-500 hover:border-brand-400 hover:text-brand-700";
  const corDaPrevisao =
    situacao === "vencida"
      ? "bg-rose-50 text-rose-700 border border-rose-200"
      : situacao === "hoje"
        ? "bg-amber-50 text-amber-700 border border-amber-200"
        : "bg-emerald-50 text-emerald-700 border border-emerald-200";
  const chip = "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition";
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" onClick={abrir} className={`${chip} ${plano.previsao ? corDaPrevisao : vazio}`}>
        <CalendarClock className="size-3.5" />
        {!plano.previsao
          ? "Definir previsão de envio"
          : situacao === "vencida"
            ? `Era para sair em ${diaParaTela(plano.previsao, quando)} — atrasado`
            : situacao === "hoje"
              ? "Sai hoje"
              : `Sai em ${diaParaTela(plano.previsao, quando)}`}
      </button>
      {etiqueta ? (
        <span className={`${chip} bg-gray-100 text-gray-700`} title="Etiqueta já comprada para este pedido">
          <Truck className="size-3.5" />
          {etiqueta} · etiqueta comprada
        </span>
      ) : (
        <button type="button" onClick={abrir} className={`${chip} ${plano.transportadora ? "bg-gray-100 text-gray-800 hover:bg-gray-200" : vazio}`}>
          <Truck className="size-3.5" />
          {plano.transportadora ?? "Definir transportadora"}
        </button>
      )}
    </div>
  );
}
