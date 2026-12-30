"use client";

/**
 * JUNTAR TECIDOS (RN-123): quando a nota criou um tecido para cada cor (o
 * fornecedor escreve a cor dentro do nome do produto), a pessoa marca os que
 * são o MESMO tecido e diz o nome. Os rolos vão juntos, cada um com a cor,
 * o peso e o preço que tinha.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Combine, Loader2, X } from "lucide-react";
import { nomeEmComum } from "@/lib/producao/nota-de-tecido-regra";

type Tecido = {
  id: string;
  name: string;
  widthM: number;
  yieldMPerKg: number;
  rolls: { color: string; remainingKg: number }[];
};

const kg = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

export function BotaoDeJuntarTecidos({ tecidos }: { tecidos: Tecido[] }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [marcados, setMarcados] = useState<string[]>([]);
  const [nome, setNome] = useState("");
  const [nomeMexido, setNomeMexido] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");

  if (tecidos.length < 2) return null;

  // na ordem da lista: o primeiro marcado é o que fica (a ficha dele vale)
  const escolhidos = tecidos.filter((t) => marcados.includes(t.id));
  const fica = escolhidos[0];
  const sugerido = nomeEmComum(escolhidos.map((t) => t.name)) ?? fica?.name ?? "";
  const nomeFinal = (nomeMexido ? nome : sugerido).trim();
  const fichaDiferente = escolhidos.some(
    (t) =>
      fica &&
      (Math.abs(t.widthM - fica.widthM) > 0.005 || Math.abs(t.yieldMPerKg - fica.yieldMPerKg) > 0.005)
  );
  const cores = [...new Set(escolhidos.flatMap((t) => t.rolls.map((r) => r.color.trim())))];

  function fechar() {
    setAberto(false);
    setMarcados([]);
    setNome("");
    setNomeMexido(false);
    setErro("");
  }

  async function juntar() {
    if (!fica || escolhidos.length < 2 || !nomeFinal) return;
    setOcupado(true);
    setErro("");
    try {
      const res = await fetch("/api/producao/tecidos/juntar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ficaId: fica.id,
          outrosIds: escolhidos.slice(1).map((t) => t.id),
          nome: nomeFinal,
        }),
      });
      if (res.ok) {
        fechar();
        router.refresh();
      } else {
        const d = await res.json().catch(() => ({}));
        setErro(d.error ?? "Não foi possível juntar os tecidos.");
      }
    } catch {
      setErro("Sem conexão. Nada foi mudado — tente de novo.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <>
      <button
        onClick={() => setAberto(true)}
        className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 hover:border-brand-300 text-gray-600 text-xs font-medium px-3 py-2 transition"
      >
        <Combine className="size-3.5" /> Juntar tecidos
      </button>
      {aberto && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4 pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]"
          onClick={fechar}
        >
          <div
            role="dialog"
            aria-label="Juntar tecidos"
            className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[90dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <h3 className="font-semibold">Juntar tecidos</h3>
              <button onClick={fechar} aria-label="Fechar" className="text-gray-400 hover:text-gray-600">
                <X className="size-5" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3 overflow-y-auto">
              <p className="text-sm text-gray-600">
                Marque os que são o <strong>mesmo tecido</strong> em cores diferentes. Eles viram um só, e
                cada rolo continua com a cor, o peso e o valor que tinha.
              </p>
              <div className="space-y-1">
                {tecidos.map((t) => {
                  const total = t.rolls.reduce((a, r) => a + r.remainingKg, 0);
                  const coresDele = [...new Set(t.rolls.map((r) => r.color.trim()))];
                  return (
                    <label
                      key={t.id}
                      className="flex items-start gap-2.5 rounded-xl border border-gray-100 px-3 py-2 cursor-pointer hover:border-brand-200"
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={marcados.includes(t.id)}
                        onChange={(e) =>
                          setMarcados((m) => (e.target.checked ? [...m, t.id] : m.filter((x) => x !== t.id)))
                        }
                      />
                      <span className="min-w-0">
                        <span className="block text-sm text-gray-800 break-words">{t.name}</span>
                        <span className="block text-[11px] text-gray-400">
                          {coresDele.length > 0 ? coresDele.join(", ") : "sem rolo"} · {kg(total)} kg em estoque
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {escolhidos.length >= 2 && (
                <div className="rounded-xl bg-gray-50 px-3.5 py-3 space-y-2">
                  <label className="block text-xs font-medium text-gray-600">
                    Nome do tecido que fica
                    <input
                      value={nomeMexido ? nome : sugerido}
                      onChange={(e) => {
                        setNome(e.target.value);
                        setNomeMexido(true);
                      }}
                      maxLength={80}
                      className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-200"
                    />
                  </label>
                  <p className="text-[11px] text-gray-500">
                    {escolhidos.length} tecidos viram um, com {cores.length}{" "}
                    {cores.length === 1 ? "cor" : "cores"}: {cores.join(", ")}.
                  </p>
                  {fichaDiferente && (
                    <p className="text-[11px] text-amber-700">
                      Os marcados têm largura ou rendimento diferentes. Vai valer a ficha de “{fica.name}” (
                      {fica.widthM.toLocaleString("pt-BR")} m · {fica.yieldMPerKg.toLocaleString("pt-BR")} m/kg) —
                      confira se são mesmo o mesmo tecido.
                    </p>
                  )}
                </div>
              )}
              {erro && (
                <p role="alert" className="rounded-xl bg-rose-50 text-rose-700 text-sm px-3.5 py-2.5">
                  {erro}
                </p>
              )}
            </div>
            <div className="px-5 py-4 border-t border-gray-100">
              <button
                onClick={juntar}
                disabled={ocupado || escolhidos.length < 2 || !nomeFinal}
                className="w-full rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white text-sm font-medium py-2.5"
              >
                {ocupado ? (
                  <Loader2 className="size-4 animate-spin inline" />
                ) : escolhidos.length < 2 ? (
                  "Marque pelo menos dois"
                ) : (
                  `Juntar ${escolhidos.length} tecidos em um`
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
