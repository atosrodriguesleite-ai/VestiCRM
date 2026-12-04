"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";

/**
 * APAGAR AS CONVERSAS DE UMA LOJA (RN-114) — a janela de confirmação.
 *
 * Mostra QUANTAS conversas e mensagens vão embora, diz o que fica, exige o
 * nome da loja digitado e apaga em etapas, mostrando o andamento de verdade
 * (o número que o servidor devolve, nunca um relógio).
 */
type Contagem = { conversas: number; mensagens: number; corte: string; conectada: boolean };

export function ApagarConversas({
  loja,
  aoFechar,
}: {
  loja: { id: string; nome: string };
  aoFechar: () => void;
}) {
  const [contagem, setContagem] = useState<Contagem | null>(null);
  const [confirmacao, setConfirmacao] = useState("");
  const [erro, setErro] = useState("");
  const [apagando, setApagando] = useState(false);
  const [apagadas, setApagadas] = useState(0);
  const [terminou, setTerminou] = useState(false);
  const [poupadas, setPoupadas] = useState(0);
  // a auditoria sai na PRIMEIRA etapa que o servidor aceitar; o corte vem
  // junto com a contagem e é o mesmo em toda etapa, também no "continuar"
  // depois de uma falha — senão a retomada apagaria as conversas que
  // nasceram durante a limpeza
  const comecouRef = useRef(false);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/companies/apagar-conversas?companyId=${encodeURIComponent(loja.id)}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!vivo) return;
        if (r.ok) setContagem(d as Contagem);
        else setErro(d.error ?? "Não foi possível contar as conversas.");
      })
      .catch(() => vivo && setErro("Sem conexão. Tente de novo."));
    return () => {
      vivo = false;
    };
  }, [loja.id]);

  const nomeConfere =
    confirmacao.trim().toLocaleLowerCase("pt-BR") === loja.nome.trim().toLocaleLowerCase("pt-BR");

  async function apagar() {
    if (apagando || !nomeConfere || !contagem) return;
    setApagando(true);
    setErro("");
    try {
      // teto de voltas: cada etapa apaga pelo menos um lote, então isto só
      // para um laço que o servidor, por defeito, nunca deixasse terminar
      for (let volta = 0; volta < 500; volta++) {
        const res = await fetch("/api/companies/apagar-conversas", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: loja.id,
            confirmacao,
            corte: contagem.corte,
            inicio: !comecouRef.current,
          }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          setErro(d.error ?? "A limpeza parou no meio. Toque em apagar para continuar.");
          return;
        }
        comecouRef.current = true;
        setApagadas((n) => n + (d.apagadas ?? 0));
        setPoupadas(d.poupadas ?? 0);
        if (!d.restam) {
          setTerminou(true);
          return;
        }
      }
      setErro("A limpeza não terminou. Toque em apagar para continuar.");
    } catch {
      setErro("Sem conexão no meio da limpeza. Toque em apagar para continuar.");
    } finally {
      setApagando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-pop">
        <p className="flex items-center gap-2 text-lg font-bold text-rose-700">
          <AlertTriangle className="size-5" />
          Apagar as conversas de {loja.nome}
        </p>

        {terminou ? (
          <>
            <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
              Pronto: <b>{apagadas}</b> {apagadas === 1 ? "conversa apagada" : "conversas apagadas"}.
              A Central desta loja começa do zero. Quem estiver com ela aberta precisa recarregar a
              tela.
            </p>
            {poupadas > 0 && (
              <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
                <b>{poupadas}</b> {poupadas === 1 ? "conversa ficou" : "conversas ficaram"}: teve
                mensagem durante a limpeza, e apagar levaria a mensagem nova junto.
              </p>
            )}
            <div className="mt-4 flex justify-end">
              <button
                onClick={aoFechar}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Fechar
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-600">
              Isso apaga <b>todas as conversas</b> da Central desta loja — abertas, na fila e
              encerradas — com as mensagens, fotos e áudios. <b>Não tem como desfazer.</b>
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">
              <div>
                <p className="text-lg font-bold tabular-nums">{contagem ? contagem.conversas : "…"}</p>
                <p className="text-[11px]">conversas</p>
              </div>
              <div>
                <p className="text-lg font-bold tabular-nums">{contagem ? contagem.mensagens : "…"}</p>
                <p className="text-[11px]">mensagens</p>
              </div>
            </div>
            <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <b>Fica como está:</b> clientes, pedidos, carteira, funil, tarefas e financeiro. O
              texto do pedido do catálogo que aparecia na conversa some; o pedido continua na tela
              Pedidos.
            </p>
            {contagem?.conectada && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                ⚠️ <b>Esta loja está com o WhatsApp conectado.</b> A conversa que receber mensagem
                durante a limpeza fica, e o alarme de &quot;WhatsApp mudo&quot; recomeça do zero (ele só
                volta a valer depois da próxima mensagem recebida). O ideal é limpar antes de
                conectar.
              </p>
            )}
            <p className="mt-3 text-sm text-slate-600">Para confirmar, digite o nome exato da loja:</p>
            <p className="mb-1 font-mono text-sm font-bold text-slate-800">{loja.nome}</p>
            <input
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
              disabled={apagando}
              placeholder="Digite o nome da loja"
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-rose-400"
            />
            {(apagando || apagadas > 0) && (
              <p className="mt-2 text-sm text-slate-600" role="status">
                {apagando ? "Apagando… " : "Parou em "}
                <b className="tabular-nums">{apagadas}</b>
                {contagem ? ` de ${contagem.conversas}` : ""} conversas.
              </p>
            )}
            {erro && <p className="mt-2 text-sm text-rose-600">{erro}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={aoFechar}
                disabled={apagando}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                {apagadas > 0 ? "Fechar" : "Cancelar"}
              </button>
              <button
                onClick={apagar}
                disabled={apagando || !nomeConfere || !contagem}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:opacity-40"
              >
                {apagando ? "Apagando…" : apagadas > 0 ? "Continuar apagando" : "Apagar definitivamente"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
