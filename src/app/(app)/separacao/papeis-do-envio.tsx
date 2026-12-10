"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Copy, FileText, Loader2, Printer, ShoppingCart } from "lucide-react";
import { DanfeSimplificado } from "@/components/pedido/danfe-simplificado";
import { copiarTexto } from "@/lib/copiar";
import { avisoDaRecusa } from "@/lib/sessao";

export type Papeis = { rastreio: string | null; chaveDaNota: string | null; contribuinte: boolean };

/**
 * OS PAPÉIS DO ENVIO na linha da Separação (RN-115): a etiqueta é impressa
 * na hora de despachar, depois de embalar — e para isso a expedição saía da
 * fila, abria o pedido e descia até o bloco de Envio, um pedido de cada vez.
 *
 * Aqui só se IMPRIME o que já foi comprado, pelas MESMAS portas da ficha do
 * pedido (o link do Melhor Envio expira: é pedido um novo a cada clique).
 * COMPRAR não mora na fila, de propósito: gasta a carteira da loja e tem
 * cotação, medidas, seguro e nota — fica na ficha do pedido, e a linha sem
 * etiqueta só dá o atalho até lá, para quem pode comprar.
 */
export function PapeisDoEnvio({
  orderId,
  papeis,
  atalhoDeCompra,
}: {
  orderId: string;
  /** nulo = o pedido não tem etiqueta comprada */
  papeis: Papeis | null;
  /** mostrar "Comprar etiqueta" (loja com Envios ligado e pessoa que pode comprar) */
  atalhoDeCompra: boolean;
}) {
  const [abrindo, setAbrindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  // o link que o servidor devolveu: fica na linha, porque a janela aberta
  // DEPOIS da resposta não tem mais o gesto do clique e o bloqueio de pop-up
  // (Safari, iPhone) a barra calado — sem ele, o botão "não fazia nada"
  const [link, setLink] = useState<string | null>(null);
  const [danfe, setDanfe] = useState(false);

  const chip = "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition";
  const neutro = `${chip} border border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50`;

  if (!papeis) {
    if (!atalhoDeCompra) return null;
    return (
      <div className="mt-2">
        <Link href={`/pedidos/${orderId}#envio`} className={neutro} title="Abre o pedido direto na cotação do frete">
          <ShoppingCart className="size-3.5" />
          Cotar e comprar etiqueta
        </Link>
      </div>
    );
  }

  async function imprimir() {
    setAbrindo(true);
    setErro(null);
    setLink(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/frete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "etiqueta" }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.url) {
        setErro(avisoDaRecusa(res.status, d, "Não foi possível abrir a etiqueta."));
        return;
      }
      setLink(d.url);
      window.open(d.url, "_blank", "noopener");
    } catch {
      setErro("Sem conexão. Confira a internet e tente de novo.");
    } finally {
      setAbrindo(false);
    }
  }

  async function copiar() {
    if (!papeis?.rastreio) return;
    // "Copiado!" só quando copiou: colar o texto antigo no WhatsApp da cliente é o estrago
    if (!(await copiarTexto(papeis.rastreio))) {
      setErro(`Não deu para copiar. O código é ${papeis.rastreio}.`);
      return;
    }
    setErro(null);
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2500);
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={imprimir}
          disabled={abrindo}
          className={`${chip} bg-brand-600 hover:bg-brand-700 text-white disabled:opacity-50`}
        >
          {abrindo ? <Loader2 className="size-3.5 animate-spin" /> : <Printer className="size-3.5" />}
          Imprimir etiqueta
        </button>
        {papeis.chaveDaNota ? (
          <button type="button" onClick={() => setDanfe((v) => !v)} aria-expanded={danfe} className={neutro}>
            <FileText className="size-3.5" />
            DANFE da nota
          </button>
        ) : (
          <a href={`/declaracao/${orderId}`} target="_blank" rel="noopener noreferrer" className={neutro}>
            <FileText className="size-3.5" />
            Declaração de conteúdo
          </a>
        )}
        {papeis.rastreio ? (
          <button type="button" onClick={copiar} className={neutro} title="Copiar o código de rastreio">
            {copiado ? <CheckCircle2 className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
            {copiado ? "Copiado!" : papeis.rastreio}
          </button>
        ) : (
          <span className="text-[11px] text-gray-500">rastreio ainda não saiu</span>
        )}
      </div>
      {link && (
        <p className="mt-1.5 text-xs text-gray-600">
          A etiqueta abre em outra aba.{" "}
          <a href={link} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 underline">
            Não abriu? Toque aqui
          </a>
          .
        </p>
      )}
      {erro && (
        <p role="alert" className="mt-1.5 text-xs text-rose-700">
          {erro}
        </p>
      )}
      {danfe && papeis.chaveDaNota && (
        <div className="mt-2 rounded-xl border border-gray-200 bg-gray-50 p-3">
          <DanfeSimplificado orderId={orderId} contribuinte={papeis.contribuinte} chaveDaEtiqueta={papeis.chaveDaNota} />
        </div>
      )}
    </div>
  );
}
