"use client";

import { useMemo, useState } from "react";
import { Check, Loader2, Plus, X } from "lucide-react";
import { Portal } from "@/components/portal";
import { avisoDaRecusa } from "@/lib/sessao";
import {
  TETO_DE_CORES,
  chave,
  coresDoModelo,
  montarCopias,
  padraoDoSku,
  tamanhosDoModelo,
  validarCopias,
  type AjusteDaCopia,
  type Recusa,
} from "@/lib/outras-cores-regra";

/**
 * RN-121 · "Criar em outras cores": a loja que cadastra UM PRODUTO POR COR
 * escolhe as cores e o sistema cria um modelo para cada uma, copiando o que é
 * do modelo. A prévia sai da MESMA função que a porta usa (`montarCopias`).
 */
export function CriarOutrasCores({
  produto,
  libraryColors,
  onClose,
  onCriado,
}: {
  produto: { id: string; name: string; sku: string; variants: { color: string; size: string; sku: string | null }[] };
  libraryColors: { name: string; hex: string }[];
  onClose: () => void;
  onCriado: () => void;
}) {
  const [ajustes, setAjustes] = useState<AjusteDaCopia[]>([]);
  const [outra, setOutra] = useState("");
  const [ativo, setAtivo] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [recusasDoServidor, setRecusasDoServidor] = useState<Recusa[]>([]);
  const [feito, setFeito] = useState<{
    criados: { id: string; nome: string; codigo: string; cor: string }[];
    semSku: boolean;
    encomendaNaoCopiada: boolean;
  } | null>(null);

  const origem = useMemo(
    () => ({ name: produto.name, sku: produto.sku, variants: produto.variants }),
    [produto]
  );
  const doModelo = useMemo(() => new Set(coresDoModelo(produto.variants).map(chave)), [produto]);
  const padrao = useMemo(() => padraoDoSku(produto.variants), [produto]);
  const tamanhos = useMemo(() => tamanhosDoModelo(produto.variants), [produto]);
  const temSkuNaOrigem = produto.variants.some((v) => (v.sku ?? "").trim());

  const copias = useMemo(() => montarCopias(origem, ajustes), [origem, ajustes]);
  // o lote é conferido na hora (repetidos entre si); o que já existe na loja
  // só o servidor sabe — ele devolve as recusas e elas aparecem na linha
  const recusas = useMemo(() => {
    const doLote = validarCopias(origem, copias);
    const vistas = new Set(doLote.map((r) => `${chave(r.cor)}|${r.campo}`));
    return [...doLote, ...recusasDoServidor.filter((r) => !vistas.has(`${chave(r.cor)}|${r.campo}`))];
  }, [origem, copias, recusasDoServidor]);

  const escolhida = (cor: string) => ajustes.some((a) => chave(a.cor) === chave(cor));
  const cheio = ajustes.length >= TETO_DE_CORES;

  function alternar(cor: string) {
    setRecusasDoServidor([]);
    setErro("");
    setAjustes((l) =>
      l.some((a) => chave(a.cor) === chave(cor))
        ? l.filter((a) => chave(a.cor) !== chave(cor))
        : l.length >= TETO_DE_CORES
          ? l
          : [...l, { cor }]
    );
  }

  function adicionarOutra() {
    const digitada = outra.replace(/\s+/g, " ").trim();
    if (!digitada) return;
    // a cor que a loja já tem entra com a grafia DA LOJA ("preto" → "Preto")
    const cor = libraryColors.find((l) => chave(l.name) === chave(digitada))?.name ?? digitada;
    if (doModelo.has(chave(cor))) {
      setErro("Este modelo já é desta cor.");
      return;
    }
    if (!escolhida(cor)) alternar(cor);
    setOutra("");
  }

  function mudar(cor: string, campo: "nome" | "codigo" | "sigla", valor: string) {
    setRecusasDoServidor((l) => l.filter((r) => !(chave(r.cor) === chave(cor) && r.campo === campo)));
    setAjustes((l) => l.map((a) => (chave(a.cor) === chave(cor) ? { ...a, [campo]: valor } : a)));
  }

  async function criar() {
    if (ajustes.length === 0 || salvando) return;
    setSalvando(true);
    setErro("");
    try {
      const res = await fetch(`/api/products/${produto.id}/outras-cores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // vai o que está NA TELA (sugerido ou digitado): o que a pessoa viu é o que nasce
        body: JSON.stringify({
          ativo,
          cores: copias.map((c) => ({
            cor: c.cor,
            nome: c.nome,
            codigo: c.codigo,
            ...(c.sigla !== null ? { sigla: c.sigla } : {}),
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setFeito(data);
      else {
        setRecusasDoServidor(Array.isArray(data.recusas) ? data.recusas : []);
        setErro(avisoDaRecusa(res.status, data, "Não deu para criar os modelos. Tente de novo."));
      }
    } catch {
      setErro("Sem conexão. Nada foi criado — tente de novo.");
    } finally {
      setSalvando(false);
    }
  }

  const campo =
    "w-full rounded-lg border px-2.5 py-2 text-sm outline-none focus:border-brand-400 transition";
  const recusaDe = (cor: string, c: Recusa["campo"]) =>
    recusas.find((r) => chave(r.cor) === chave(cor) && r.campo === c)?.frase;
  const hexDe = (cor: string) => libraryColors.find((l) => chave(l.name) === chave(cor))?.hex;
  const disponiveis = libraryColors.filter((c) => !doModelo.has(chave(c.name)));

  return (
    <Portal>
      <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]">
        <div className="absolute inset-0 bg-black/40 animate-fade-in" onClick={salvando ? undefined : feito ? onCriado : onClose} />
        <div
          role="dialog"
          aria-label="Criar este modelo em outras cores"
          className="relative bg-white rounded-t-2xl md:rounded-2xl shadow-pop w-full md:max-w-2xl max-h-[calc(100dvh_-_var(--kb,0px)_-_1.5rem)] overflow-y-auto thin-scroll animate-fade-up p-5 md:p-6"
        >
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <h3 className="font-semibold text-lg leading-tight">Criar em outras cores</h3>
              <p className="text-xs text-gray-500 mt-0.5">
                {produto.name} · {produto.sku}
              </p>
            </div>
            <button type="button" onClick={feito ? onCriado : onClose} className="text-gray-400 p-1" aria-label="Fechar">
              <X className="size-5" />
            </button>
          </div>

          {feito ? (
            <div>
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4">
                <p className="font-semibold text-emerald-800 flex items-center gap-1.5">
                  <Check className="size-4" />
                  {feito.criados.length === 1 ? "1 modelo criado" : `${feito.criados.length} modelos criados`}
                </p>
                <ul className="mt-2 space-y-1 text-sm text-emerald-900">
                  {feito.criados.map((c) => (
                    <li key={c.id}>
                      <span className="font-medium">{c.nome}</span> · {c.cor} · <span className="text-emerald-700">{c.codigo}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="text-sm text-gray-600 mt-3">
                Falta em cada um: <strong>a foto</strong> e <strong>o estoque</strong> (nascem sem foto e com estoque zero).
                Sem foto o modelo não aparece no catálogo.
              </p>
              {feito.semSku && (
                <p className="text-sm text-amber-700 mt-2">
                  Os tamanhos nasceram <strong>sem SKU</strong>. Se você usa SKU (loja online), preencha na grade de cada modelo.
                </p>
              )}
              {feito.encomendaNaoCopiada && (
                <p className="text-sm text-amber-700 mt-2">
                  O modelo original vende sob encomenda. Nos novos, quem liga essa opção é a gerência.
                </p>
              )}
              <button
                type="button"
                onClick={onCriado}
                className="mt-4 w-full rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-medium py-2.5 text-sm transition"
              >
                Fechar
              </button>
            </div>
          ) : (
            <>
              <p className="text-sm text-gray-600">
                Escolha as cores. O sistema cria <strong>um modelo para cada cor</strong>, igual a este:
                mesmos preços, categoria e tamanhos ({tamanhos.join(", ") || "sem tamanhos"}).
                A foto e o estoque você coloca depois, em cada um.
              </p>
              <p className="text-[11px] text-gray-400 mt-1">
                A cópia usa o que está salvo na ficha. Se você mudou algo agora, salve antes.
              </p>

              <div className="mt-4">
                <p className="text-sm font-medium mb-1.5">Cores</p>
                <div className="flex flex-wrap gap-1.5">
                  {disponiveis.map((c) => {
                    const on = escolhida(c.name);
                    return (
                      <button
                        key={c.name}
                        type="button"
                        aria-pressed={on}
                        disabled={!on && cheio}
                        onClick={() => alternar(c.name)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
                          on ? "border-brand-500 bg-brand-50 text-brand-800" : "border-gray-200 text-gray-700 hover:border-brand-300"
                        }`}
                      >
                        <span className="size-3.5 rounded-full border border-black/10" style={{ background: c.hex }} />
                        {c.name}
                        {on && <Check className="size-3" />}
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-2 mt-2">
                  <input
                    value={outra}
                    onChange={(e) => setOutra(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        adicionarOutra();
                      }
                    }}
                    maxLength={40}
                    aria-label="Outra cor"
                    placeholder="Outra cor (escreva o nome)"
                    className={`${campo} border-gray-200`}
                  />
                  <button
                    type="button"
                    onClick={adicionarOutra}
                    disabled={!outra.trim() || cheio}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-gray-200 hover:border-brand-300 px-3 text-sm font-medium text-gray-700 disabled:opacity-40 transition"
                  >
                    <Plus className="size-4" />
                    Adicionar
                  </button>
                </div>
                {cheio && <p className="text-[11px] text-amber-700 mt-1">São até {TETO_DE_CORES} cores por vez.</p>}
              </div>

              {copias.length > 0 && (
                <div className="mt-5">
                  <p className="text-sm font-medium">O que vai ser criado</p>
                  <p className="text-[11px] text-gray-400 mb-2">
                    O sistema sugeriu {padrao ? "o nome, o código e o SKU" : "o nome e o código"}. Pode corrigir o que quiser.
                  </p>
                  <ul className="space-y-2.5">
                    {copias.map((c) => {
                      const rCor = recusaDe(c.cor, "cor");
                      const rNome = recusaDe(c.cor, "nome");
                      const rCod = recusaDe(c.cor, "codigo");
                      const rSig = recusaDe(c.cor, "sigla");
                      const borda = (r?: string) => (r ? "border-red-400 bg-red-50" : "border-gray-200");
                      return (
                        <li key={chave(c.cor)} className="rounded-xl border border-gray-200 p-3">
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                              <span
                                className="size-4 rounded-full border border-black/10"
                                style={{ background: hexDe(c.cor) ?? "#e5e7eb" }}
                              />
                              {c.cor}
                            </span>
                            <button
                              type="button"
                              onClick={() => alternar(c.cor)}
                              className="text-xs text-gray-400 hover:text-red-600"
                              aria-label={`Tirar a cor ${c.cor}`}
                            >
                              tirar
                            </button>
                          </div>
                          {rCor && <p className="text-xs text-red-600 mb-2">{rCor}</p>}
                          <div className={`grid gap-2 ${padrao ? "md:grid-cols-[1fr_1fr_6rem]" : "md:grid-cols-2"}`}>
                            <label className="block">
                              <span className="block text-[11px] text-gray-500 mb-0.5">Nome</span>
                              <input
                                value={c.nome}
                                onChange={(e) => mudar(c.cor, "nome", e.target.value)}
                                aria-label={`Nome do modelo na cor ${c.cor}`}
                                className={`${campo} ${borda(rNome)}`}
                              />
                            </label>
                            <label className="block">
                              <span className="block text-[11px] text-gray-500 mb-0.5">Código do modelo</span>
                              <input
                                value={c.codigo}
                                onChange={(e) => mudar(c.cor, "codigo", e.target.value)}
                                aria-label={`Código do modelo na cor ${c.cor}`}
                                className={`${campo} ${borda(rCod)}`}
                              />
                            </label>
                            {padrao && (
                              <label className="block">
                                <span className="block text-[11px] text-gray-500 mb-0.5">Sigla no SKU</span>
                                <input
                                  value={c.sigla ?? ""}
                                  onChange={(e) => mudar(c.cor, "sigla", e.target.value)}
                                  aria-label={`Sigla da cor ${c.cor} no SKU`}
                                  className={`${campo} ${borda(rSig)}`}
                                />
                              </label>
                            )}
                          </div>
                          {(rNome || rCod || rSig) && (
                            <p className="text-xs text-red-600 mt-1.5">{rNome || rCod || rSig}</p>
                          )}
                          {padrao && (
                            <p className="text-[11px] text-gray-400 mt-1.5 break-words">
                              SKU dos tamanhos: {c.variacoes.map((v) => v.sku ?? "—").join(" · ")}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {!padrao && (
                    <p className="text-[11px] text-amber-700 mt-2">
                      {temSkuNaOrigem
                        ? "Não consegui descobrir onde a cor fica no SKU deste modelo, então os tamanhos dos novos nascem sem SKU (para não repetir SKU). Você preenche na grade depois."
                        : "Este modelo não tem SKU nos tamanhos, então os novos também nascem sem."}
                    </p>
                  )}
                </div>
              )}

              <label className="flex items-start gap-2 mt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ativo}
                  onChange={(e) => setAtivo(e.target.checked)}
                  className="mt-0.5 size-4 accent-brand-600"
                />
                <span className="text-sm">
                  <span className="font-medium">Deixar os modelos novos ativos</span>
                  <span className="block text-[11px] text-gray-500">
                    Mesmo ativos, eles só aparecem no catálogo depois que você colocar a foto.
                    Desmarque se quiser liberar um por um.
                  </span>
                </span>
              </label>

              {erro && <p className="text-sm text-red-600 mt-3" role="alert">{erro}</p>}

              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={salvando}
                  className="rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={criar}
                  disabled={ajustes.length === 0 || salvando || recusas.length > 0}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white font-medium py-2.5 text-sm transition"
                >
                  {salvando && <Loader2 className="size-4 animate-spin" />}
                  {ajustes.length === 0
                    ? "Escolha as cores"
                    : ajustes.length === 1
                      ? "Criar 1 modelo"
                      : `Criar ${ajustes.length} modelos`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </Portal>
  );
}
