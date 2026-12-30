"use client";

/**
 * LANÇAR NOTA FISCAL DE TECIDO (RN-122): a pessoa escolhe o XML da nota, o
 * servidor lê e devolve as linhas com o tecido e a cor já sugeridos; ela
 * confere e lança. Quilos e valor do quilo são os da nota — a tela não os
 * edita (só pede os quilos da linha que não é vendida em kg).
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, Loader2, Undo2, X } from "lucide-react";
import type { ItemDaNota, NotaDeTecido, Sugestao } from "@/lib/producao/nota-de-tecido-regra";
import { numeroBR } from "@/lib/numero-br";

export type NotaLancada = {
  id: string;
  numero: string;
  fornecedor: string;
  em: string;
  por: string | null;
  kg: number;
  rolos: number;
};

type Previa = {
  nota: Omit<NotaDeTecido, "itens">;
  jaLancada: { em: string; por: string | null } | null;
  parecidaCom: { numero: string; em: string } | null;
  itens: (ItemDaNota & { sugestao: Sugestao; precoPorKg: number | null })[];
  tecidos: { id: string; name: string }[];
};

type Linha = {
  entra: boolean;
  /** id do tecido, ou "novo" */
  tecido: string;
  cor: string;
  kg: string;
  /** quantos rolos físicos vieram nesta linha (RN-124) */
  rolos: string;
  nome: string;
  largura: string;
  rendimento: string;
};

const NOVO = "novo";
const brl = (v: number, casas = 2) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: casas, maximumFractionDigits: casas });
const kgBR = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
const virgula = (v: number | null) => (v == null ? "" : String(v).replace(".", ","));
const dataBR = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

/**
 * "15.380" é lido como quinze mil (a régua da casa: ponto em grupos de três é
 * milhar) — e a nota impressa escreve 15,380 kg. A tela DIZ como leu.
 */
export const pontoViraMilhar = (texto: string) => /^\d{1,3}(\.\d{3})+$/.test(texto.trim());

const inputCls =
  "w-full rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm outline-none focus:border-brand-400";

export function BotaoDaNotaDeTecido() {
  const router = useRouter();
  const [aberta, setAberta] = useState(false);
  const [xml, setXml] = useState("");
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [linhas, setLinhas] = useState<Record<number, Linha>>({});
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [feito, setFeito] = useState("");

  function fechar() {
    setAberta(false);
    setXml("");
    setPrevia(null);
    setLinhas({});
    setErro("");
    setFeito("");
  }

  async function escolher(arquivo: File | undefined) {
    if (!arquivo) return;
    setErro("");
    setFeito("");
    setPrevia(null);
    if (/\.pdf$/i.test(arquivo.name) || arquivo.type === "application/pdf") {
      setErro(
        "Este é o PDF da nota. O sistema lê o arquivo XML — é o outro arquivo que o fornecedor manda no mesmo e-mail (termina em .xml)."
      );
      return;
    }
    setOcupado(true);
    try {
      const texto = await arquivo.text();
      const res = await fetch("/api/producao/notas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao: "ler", xml: texto }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(d.error ?? "Não foi possível ler a nota.");
        return;
      }
      const p = d as Previa;
      setXml(texto);
      setPrevia(p);
      setLinhas(
        Object.fromEntries(
          p.itens.map((i) => [
            i.n,
            {
              entra: true,
              tecido: i.sugestao.fabricId ?? NOVO,
              cor: i.sugestao.color,
              kg: "",
              rolos: "1",
              nome: i.sugestao.ficha.name,
              largura: virgula(i.sugestao.ficha.widthM),
              rendimento: virgula(i.sugestao.ficha.yieldMPerKg),
            } satisfies Linha,
          ])
        )
      );
    } catch {
      setErro("Não foi possível ler o arquivo. Confira a internet e tente de novo.");
    } finally {
      setOcupado(false);
    }
  }

  const mudar = (n: number, parte: Partial<Linha>) =>
    setLinhas((l) => ({ ...l, [n]: { ...l[n], ...parte } }));

  /** o que falta em cada linha marcada — vazio = pode lançar */
  function falta(i: Previa["itens"][number]): string {
    const l = linhas[i.n];
    if (!l?.entra) return "";
    if (!l.cor.trim()) return "diga a cor";
    if (!i.emKg && !((numeroBR(l.kg) ?? 0) > 0)) return "informe os quilos";
    if (!(parseInt(l.rolos, 10) >= 1) || parseInt(l.rolos, 10) > 40) return "diga quantos rolos vieram (de 1 a 40)";
    if (l.tecido === NOVO) {
      if (!l.nome.trim()) return "dê um nome ao tecido";
      if (!((numeroBR(l.largura) ?? 0) > 0)) return "informe a largura";
      if (!((numeroBR(l.rendimento) ?? 0) > 0)) return "informe o rendimento";
    }
    return "";
  }

  const marcadas = previa?.itens.filter((i) => linhas[i.n]?.entra) ?? [];
  const pode = Boolean(previa) && !previa!.jaLancada && marcadas.length > 0 && marcadas.every((i) => !falta(i));

  async function lancar() {
    if (!previa || !pode) return;
    setOcupado(true);
    setErro("");
    try {
      const res = await fetch("/api/producao/notas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acao: "lancar",
          xml,
          itens: marcadas.map((i) => {
            const l = linhas[i.n];
            const ficha = i.sugestao.ficha;
            return {
              n: i.n,
              fabricId: l.tecido === NOVO ? null : l.tecido,
              novo:
                l.tecido === NOVO
                  ? {
                      name: l.nome.trim(),
                      widthM: numeroBR(l.largura) ?? 0,
                      yieldMPerKg: numeroBR(l.rendimento) ?? 0,
                      grammage: ficha.grammage,
                      composition: ficha.composition,
                    }
                  : null,
              color: l.cor.trim(),
              kg: i.emKg ? null : numeroBR(l.kg),
              rolos: parseInt(l.rolos, 10) || 1,
            };
          }),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(d.error ?? "Não foi possível lançar a nota.");
        return;
      }
      const total = (d.rolos as { kg: number }[]).reduce((a, r) => a + r.kg, 0);
      setFeito(`Nota ${previa.nota.numero} lançada: ${kgBR(total)} kg entraram no estoque de tecidos.`);
      setPrevia(null);
      setXml("");
      router.refresh();
    } catch {
      setErro("Sem resposta do servidor. Antes de tentar de novo, confira na lista se a nota entrou.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <>
      <button
        onClick={() => setAberta(true)}
        className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-medium px-3 py-2 transition"
      >
        <FileText className="size-3.5" /> Lançar nota fiscal
      </button>

      {aberta && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4 pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]"
          role="dialog"
          aria-modal="true"
          aria-label="Lançar nota fiscal de tecido"
        >
          <div className="bg-white w-full sm:max-w-3xl max-h-full sm:max-h-[90vh] rounded-t-2xl sm:rounded-2xl flex flex-col">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100">
              <h3 className="font-semibold">Lançar nota fiscal de tecido</h3>
              <button onClick={fechar} aria-label="Fechar" className="text-gray-400 hover:text-gray-600 p-1">
                <X className="size-4" />
              </button>
            </div>

            <div className="overflow-y-auto px-5 py-4 space-y-4">
              {!previa && (
                <div>
                  <p className="text-sm text-gray-600">
                    Escolha o <strong>arquivo XML</strong> da nota — é o que o fornecedor manda no mesmo e-mail do
                    PDF. O sistema lê os quilos e o valor de cada tecido; você só confere.
                  </p>
                  <label className="mt-3 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-200 hover:border-brand-300 px-4 py-8 cursor-pointer text-sm text-gray-500">
                    {ocupado ? <Loader2 className="size-5 animate-spin" /> : <FileText className="size-5" />}
                    {ocupado ? "Lendo a nota…" : "Toque para escolher o arquivo .xml"}
                    <input
                      type="file"
                      accept=".xml,text/xml,application/xml"
                      className="hidden"
                      disabled={ocupado}
                      onChange={(e) => {
                        void escolher(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              )}

              {feito && <p className="rounded-xl bg-emerald-50 text-emerald-800 text-sm px-3.5 py-2.5">{feito}</p>}
              {erro && <p role="alert" className="rounded-xl bg-rose-50 text-rose-700 text-sm px-3.5 py-2.5">{erro}</p>}

              {previa && (
                <>
                  <div className="rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm">
                    <p className="font-semibold text-gray-800">
                      Nota {previa.nota.numero} · {previa.nota.emitente.nome}
                    </p>
                    <p className="text-xs text-gray-500">
                      {previa.nota.emitidaEm && `emitida em ${previa.nota.emitidaEm.split("-").reverse().join("/")} · `}
                      total {brl(previa.nota.valorTotal)}
                      {previa.nota.destinatario.nome && ` · para ${previa.nota.destinatario.nome}`}
                    </p>
                    {previa.nota.autorizada === null && (
                      <p className="text-xs text-amber-700 mt-1">
                        Este arquivo não traz o protocolo de autorização da SEFAZ. Confira se é a nota final.
                      </p>
                    )}
                  </div>

                  {previa.jaLancada && (
                    <p role="alert" className="rounded-xl bg-amber-50 text-amber-800 text-sm px-3.5 py-2.5">
                      Esta nota já foi lançada em {dataBR(previa.jaLancada.em)}
                      {previa.jaLancada.por ? ` por ${previa.jaLancada.por}` : ""}. Para lançar de novo, desfaça o
                      lançamento anterior na lista de notas.
                    </p>
                  )}

                  {!previa.jaLancada && previa.parecidaCom && (
                    <p role="alert" className="rounded-xl bg-amber-50 text-amber-800 text-sm px-3.5 py-2.5">
                      Atenção: a nota {previa.parecidaCom.numero} deste mesmo fornecedor, lançada em{" "}
                      {dataBR(previa.parecidaCom.em)}, tem exatamente os mesmos quilos. Se for o mesmo tecido, não
                      lance de novo — o estoque entraria em dobro.
                    </p>
                  )}
                  {!previa.jaLancada && !previa.parecidaCom && previa.nota.remessa && (
                    <p className="rounded-xl bg-amber-50 text-amber-800 text-sm px-3.5 py-2.5">
                      Esta é uma nota de <strong>remessa</strong>
                      {previa.nota.natureza ? ` (${previa.nota.natureza})` : ""}. Nesse tipo de compra costuma existir
                      também a nota de <strong>venda</strong> do mesmo tecido. Lance só uma das duas, senão o estoque
                      entra em dobro.
                    </p>
                  )}

                  <ul className="space-y-3">
                    {previa.itens.map((i) => {
                      const l = linhas[i.n];
                      if (!l) return null;
                      const kg = i.emKg ? i.quantidade : (numeroBR(l.kg) ?? 0);
                      const porKg = kg > 0 ? i.valorTotal / kg : null;
                      const aviso = falta(i);
                      return (
                        <li key={i.n} className={`rounded-xl border p-3.5 ${l.entra ? "border-gray-200" : "border-gray-100 opacity-60"}`}>
                          <label className="flex items-start gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={l.entra}
                              onChange={(e) => mudar(i.n, { entra: e.target.checked })}
                              className="mt-1"
                            />
                            <span className="min-w-0">
                              <span className="block text-sm font-medium text-gray-800 break-words">{i.descricao}</span>
                              <span className="block text-xs text-gray-500">
                                {kgBR(i.quantidade)} {i.unidade || "un."} · total {brl(i.valorTotal)}
                                {porKg != null && (
                                  <strong className="text-gray-700"> · {brl(porKg, 4)} por kg</strong>
                                )}
                              </span>
                            </span>
                          </label>

                          {l.entra && (
                            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <label className="block text-xs font-medium text-gray-600">
                                Tecido
                                {i.sugestao.origem === "lembrado" && l.tecido === i.sugestao.fabricId && (
                                  <span className="ml-1.5 text-emerald-700 font-normal">reconhecido</span>
                                )}
                                {i.sugestao.origem === "pelo-nome" && l.tecido === i.sugestao.fabricId && (
                                  <span className="ml-1.5 text-emerald-700 font-normal">reconhecido pelo nome</span>
                                )}
                                {i.sugestao.origem === "parecido" && l.tecido === i.sugestao.fabricId && (
                                  <span className="ml-1.5 text-amber-700 font-normal">parece este — confira</span>
                                )}
                                <select
                                  value={l.tecido}
                                  onChange={(e) => mudar(i.n, { tecido: e.target.value })}
                                  className={inputCls + " mt-1 bg-white"}
                                >
                                  {previa.tecidos.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                                  <option value={NOVO}>➕ Criar tecido novo</option>
                                </select>
                              </label>
                              <label className="block text-xs font-medium text-gray-600">
                                Cor
                                <input
                                  value={l.cor}
                                  onChange={(e) => mudar(i.n, { cor: e.target.value })}
                                  placeholder="Preto"
                                  className={inputCls + " mt-1"}
                                />
                              </label>
                              <label className="block text-xs font-medium text-gray-600 sm:col-span-2">
                                Quantos rolos vieram
                                <input
                                  aria-label={`Quantos rolos vieram na linha ${i.n}`}
                                  value={l.rolos}
                                  onChange={(e) => mudar(i.n, { rolos: e.target.value.replace(/\D/g, "") })}
                                  inputMode="numeric"
                                  className={inputCls + " mt-1 sm:max-w-[8rem]"}
                                />
                                <span className="block mt-0.5 font-normal text-[11px] text-gray-400">
                                  A nota só diz os quilos. No corte você conta em rolos, e os quilos são divididos
                                  por igual entre eles.
                                </span>
                              </label>
                              {!i.emKg && (
                                <label className="block text-xs font-medium text-gray-600 sm:col-span-2">
                                  Quilos que chegaram (a nota está em &quot;{i.unidade || "?"}&quot;, não em kg)
                                  <input
                                    value={l.kg}
                                    onChange={(e) => mudar(i.n, { kg: e.target.value })}
                                    inputMode="decimal"
                                    placeholder="0,00"
                                    className={inputCls + " mt-1"}
                                  />
                                  {kg > 0 && (
                                    <span className="block mt-1 font-normal text-gray-600">
                                      Lido como <strong>{kgBR(kg)} kg</strong>
                                      {porKg != null && <> — {brl(porKg, 4)} por kg</>}.
                                    </span>
                                  )}
                                  {pontoViraMilhar(l.kg) && (
                                    <span role="alert" className="block mt-1 font-normal text-rose-600">
                                      Você digitou com ponto e o sistema leu como milhar ({kgBR(kg)} quilos). Se são
                                      casas decimais, use vírgula: {l.kg.trim().replace(".", ",")}.
                                    </span>
                                  )}
                                </label>
                              )}
                              {l.tecido === NOVO && (
                                <>
                                  <label className="block text-xs font-medium text-gray-600 sm:col-span-2">
                                    Nome do tecido novo
                                    <input
                                      value={l.nome}
                                      onChange={(e) => mudar(i.n, { nome: e.target.value })}
                                      maxLength={80}
                                      className={inputCls + " mt-1"}
                                    />
                                    <span className="font-normal text-gray-400">
                                      Linhas com o mesmo nome viram um tecido só, com uma cor em cada.
                                    </span>
                                  </label>
                                  <label className="block text-xs font-medium text-gray-600">
                                    Largura (m)
                                    <input
                                      value={l.largura}
                                      onChange={(e) => mudar(i.n, { largura: e.target.value })}
                                      inputMode="decimal"
                                      placeholder="1,60"
                                      className={inputCls + " mt-1"}
                                    />
                                  </label>
                                  <label className="block text-xs font-medium text-gray-600">
                                    Rendimento (m por kg)
                                    <input
                                      value={l.rendimento}
                                      onChange={(e) => mudar(i.n, { rendimento: e.target.value })}
                                      inputMode="decimal"
                                      placeholder="2,40"
                                      className={inputCls + " mt-1"}
                                    />
                                  </label>
                                </>
                              )}
                              {aviso && <p className="sm:col-span-2 text-xs text-rose-600">Falta: {aviso}.</p>}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-gray-100">
              <button onClick={fechar} className="rounded-xl border border-gray-200 text-gray-600 text-sm px-4 py-2">
                {feito && !previa ? "Fechar" : "Cancelar"}
              </button>
              {previa && (
                <button
                  onClick={lancar}
                  disabled={!pode || ocupado}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2"
                >
                  {ocupado && <Loader2 className="size-4 animate-spin" />}
                  Lançar {marcadas.length} {marcadas.length === 1 ? "linha" : "linhas"} no estoque
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** As últimas notas lançadas, com o desfazer (só enquanto nenhum rolo dela foi cortado). */
export function NotasLancadas({ notas }: { notas: NotaLancada[] }) {
  const router = useRouter();
  const [ocupada, setOcupada] = useState<string | null>(null);
  const [erro, setErro] = useState("");
  if (notas.length === 0) return null;

  async function desfazer(n: NotaLancada) {
    if (
      !window.confirm(
        `Desfazer o lançamento da nota ${n.numero}? Os ${n.rolos} rolo(s) que ela trouxe saem do estoque de tecidos.`
      )
    )
      return;
    setOcupada(n.id);
    setErro("");
    const res = await fetch(`/api/producao/notas/${n.id}`, { method: "DELETE" }).catch(() => null);
    setOcupada(null);
    if (res?.ok) router.refresh();
    else {
      const d = res ? await res.json().catch(() => ({})) : {};
      setErro(d.error ?? "Não foi possível desfazer.");
    }
  }

  return (
    <div className="mt-4 border-t border-gray-100 pt-3">
      <p className="text-xs font-semibold text-gray-500 mb-1.5">Notas fiscais lançadas</p>
      {erro && <p role="alert" className="text-xs text-rose-600 mb-1.5">{erro}</p>}
      <ul className="space-y-1">
        {notas.map((n) => (
          <li key={n.id} className="flex items-center justify-between gap-2 text-xs text-gray-600">
            <span className="min-w-0 truncate">
              <strong className="text-gray-800">NF {n.numero}</strong> · {n.fornecedor} · {kgBR(n.kg)} kg · lançada em{" "}
              {dataBR(n.em)}
              {n.por ? ` por ${n.por}` : ""}
            </span>
            <button
              onClick={() => desfazer(n)}
              disabled={ocupada === n.id}
              className="shrink-0 inline-flex items-center gap-1 text-gray-400 hover:text-rose-600"
            >
              {ocupada === n.id ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />}
              desfazer
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
