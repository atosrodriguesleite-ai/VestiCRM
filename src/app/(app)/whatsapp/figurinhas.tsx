"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { TETO_DE_FIGURINHAS, TETO_DO_ENVIO } from "@/lib/figurinhas-regra";

/**
 * AS FIGURINHAS DA LOJA NA CENTRAL (RN-119).
 *
 * Pedido do dono (18/12/2026): salvar figurinhas do WhatsApp e usar nas
 * conversas com as clientes. A coleção é da LOJA (a Central é compartilhada):
 * um toque manda; o "+" sobe uma imagem, que o servidor transforma em
 * figurinha; e as que chegam ou saem numa conversa se salvam pelo menu da
 * mensagem ("Salvar figurinha").
 */

export type FigurinhaDaTela = {
  id: string;
  animada: boolean;
  criadaPor: string | null;
  criadaPorId: string | null;
};

export const enderecoDaFigurinha = (id: string) => `/api/figurinhas/${id}/img`;

function lerComoDataUrl(arquivo: Blob): Promise<string> {
  return new Promise((ok, falhou) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => falhou(r.error);
    r.readAsDataURL(arquivo);
  });
}

export function PainelDeFigurinhas({
  onEnviar,
  usuarioId,
  gerencia,
  className = "",
}: {
  onEnviar: (f: FigurinhaDaTela) => void;
  usuarioId: string;
  gerencia: boolean;
  className?: string;
}) {
  const [lista, setLista] = useState<FigurinhaDaTela[] | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [subindo, setSubindo] = useState(false);
  const [apagando, setApagando] = useState(false);
  const arquivoRef = useRef<HTMLInputElement>(null);

  const carregar = useCallback(async () => {
    try {
      const res = await fetch("/api/figurinhas");
      if (!res.ok) throw new Error(String(res.status));
      const j = (await res.json()) as { figurinhas: FigurinhaDaTela[] };
      setLista(j.figurinhas);
    } catch {
      setLista((l) => l ?? []);
      setAviso("Não deu para carregar as figurinhas. Feche e abra de novo.");
    }
  }, []);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function subir(arquivo: File) {
    setAviso(null);
    if (!arquivo.type.startsWith("image/")) {
      setAviso("Escolha uma imagem (PNG, JPG ou WebP).");
      return;
    }
    if (arquivo.size > TETO_DO_ENVIO) {
      setAviso("Imagem grande demais para virar figurinha (máximo 3 MB).");
      return;
    }
    setSubindo(true);
    try {
      const res = await fetch("/api/figurinhas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataUrl: await lerComoDataUrl(arquivo) }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        figurinha?: FigurinhaDaTela;
        jaExistia?: boolean;
        error?: string;
      };
      if (!res.ok || !j.figurinha) {
        setAviso(res.status === 413 ? "Imagem grande demais para virar figurinha (máximo 3 MB)." : j.error ?? "Não deu para salvar a figurinha. Tente de novo.");
        return;
      }
      const nova = j.figurinha;
      setLista((l) => [nova, ...(l ?? []).filter((f) => f.id !== nova.id)]);
      if (j.jaExistia) setAviso("Essa figurinha já estava salva.");
    } catch {
      setAviso("Não deu para salvar a figurinha (sem conexão?).");
    } finally {
      setSubindo(false);
    }
  }

  async function apagar(f: FigurinhaDaTela) {
    setAviso(null);
    try {
      const res = await fetch(`/api/figurinhas/${f.id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setAviso(j.error ?? "Não deu para apagar. Tente de novo.");
        return;
      }
      setLista((l) => (l ?? []).filter((x) => x.id !== f.id));
    } catch {
      setAviso("Não deu para apagar (sem conexão?).");
    }
  }

  const podeApagar = (f: FigurinhaDaTela) => gerencia || f.criadaPorId === usuarioId;
  const temApagavel = (lista ?? []).some(podeApagar);

  return (
    <div
      className={`bg-white rounded-xl border border-gray-100 shadow-pop z-20 flex flex-col ${className}`}
    >
      <div className="flex items-center justify-between gap-2 px-3 pt-2 pb-1 shrink-0">
        <p className="text-[11px] font-bold text-gray-500">
          Figurinhas da loja{lista ? ` · ${lista.length}` : ""}
        </p>
        {temApagavel && (
          <button
            type="button"
            onClick={() => setApagando((v) => !v)}
            className={`text-[11px] font-semibold flex items-center gap-1 ${
              apagando ? "text-rose-600" : "text-gray-400 hover:text-gray-600"
            }`}
          >
            {apagando ? <X className="size-3" /> : <Trash2 className="size-3" />}
            {apagando ? "Pronto" : "Apagar"}
          </button>
        )}
      </div>
      {aviso && (
        <p role="status" className="mx-3 mb-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
          {aviso}
        </p>
      )}
      <div className="max-h-56 overflow-y-auto thin-scroll px-2 pb-2">
        {lista === null ? (
          <p className="flex items-center gap-2 px-1 py-4 text-xs text-gray-400">
            <Loader2 className="size-3.5 animate-spin" /> Carregando…
          </p>
        ) : (
          <div className="grid grid-cols-4 sm:grid-cols-5 gap-1.5">
            <button
              type="button"
              disabled={subindo || lista.length >= TETO_DE_FIGURINHAS}
              onClick={() => arquivoRef.current?.click()}
              title={
                lista.length >= TETO_DE_FIGURINHAS
                  ? `A loja já tem ${TETO_DE_FIGURINHAS} figurinhas. Apague alguma para salvar outra.`
                  : "Criar figurinha a partir de uma imagem"
              }
              className="aspect-square rounded-lg border border-dashed border-gray-300 text-gray-400 hover:border-brand-400 hover:text-brand-600 grid place-items-center transition disabled:opacity-50"
            >
              {subindo ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-5" />}
              <span className="sr-only">Criar figurinha</span>
            </button>
            {lista.map((f) => (
              <div key={f.id} className="relative aspect-square">
                <button
                  type="button"
                  onClick={() => (apagando ? undefined : onEnviar(f))}
                  title={
                    apagando
                      ? undefined
                      : `Enviar figurinha${f.criadaPor ? ` (salva por ${f.criadaPor})` : ""}`
                  }
                  className="size-full rounded-lg hover:bg-brand-50 p-0.5 transition"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={enderecoDaFigurinha(f.id)}
                    alt="Figurinha"
                    loading="lazy"
                    className="size-full object-contain"
                  />
                </button>
                {apagando && podeApagar(f) && (
                  <button
                    type="button"
                    onClick={() => void apagar(f)}
                    title="Apagar esta figurinha"
                    className="absolute -top-1 -right-1 size-5 rounded-full bg-rose-600 text-white grid place-items-center shadow"
                  >
                    <X className="size-3" />
                    <span className="sr-only">Apagar figurinha</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {lista !== null && lista.length === 0 && (
          <p className="px-1 pt-2 text-xs text-gray-400">
            Nenhuma figurinha salva ainda. Toque no + para criar uma, ou segure numa
            figurinha da conversa e escolha “Salvar nas figurinhas da loja”.
          </p>
        )}
      </div>
      <input
        ref={arquivoRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const a = e.target.files?.[0];
          e.target.value = "";
          if (a) void subir(a);
        }}
      />
    </div>
  );
}
