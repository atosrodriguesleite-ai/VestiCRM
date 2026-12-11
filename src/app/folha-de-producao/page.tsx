import Link from "next/link";
import { db } from "@/lib/db";
import { porteiraEtiquetasTela } from "@/lib/etiquetas/gate";
import { pedidosNaLoja } from "@/lib/etiquetas/separacao";
import { diaParaTela, somarParaProducao } from "@/lib/etiquetas/expedicao-regra";
import { diaSP } from "@/lib/dia";
import { BotaoImprimir } from "../contagem-de-estoque/botao-imprimir";

export const dynamic = "force-dynamic";

/**
 * LISTA PARA A PRODUÇÃO (RN-116) — página para imprimir em A4 (pedido do
 * dono, 10/12/2026: "as peças que não têm estoque precisam ser passadas para
 * produção, à vista e vinculadas ao pedido"). Fora da área com menu, como a
 * folha da expedição; a porteira é a da Separação e os pedidos são os que a
 * pessoa enxerga (RN-007).
 *
 * Duas leituras da MESMA lista: por PEÇA (o total a fazer de cada cor ×
 * tamanho, com os pedidos que a esperam — é o que a confecção corta e
 * costura) e por PEDIDO (o que cada um espera — é o que a expedição confere
 * quando a peça chega). Só lê: quem tira a peça da lista é a conferência
 * dela na tela de Separação.
 */
export default async function FolhaDeProducaoPage() {
  const user = await porteiraEtiquetasTela();
  const agora = new Date();
  const [{ pedidos, cortada }, company] = await Promise.all([
    pedidosNaLoja(user),
    db.company.findUnique({ where: { id: user.companyId }, select: { name: true } }),
  ]);
  const comProducao = pedidos.filter((p) => p.producao);
  // a peça que já voltou pronta (RN-117) não entra no "o que fazer": a confecção não refaz o que entregou
  const porPeca = somarParaProducao(comProducao).filter((p) => p.quantidade > 0);
  const total = porPeca.reduce((s, p) => s + p.quantidade, 0);
  // "esperando" a confecção é só o pedido com peça AINDA por fazer (o que só tem peça pronta espera a conferência)
  const esperando = comProducao.filter((p) => p.producao!.total > p.producao!.prontas).length;
  const emitidaEm = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(agora);
  const th = "border border-gray-700 px-1.5 py-1 text-left text-[9px] font-bold uppercase";
  const td = "border border-gray-700 px-1.5 py-1.5 text-[11px] align-top";

  return (
    <div className="mx-auto max-w-[210mm] bg-white p-8 text-gray-900 print:p-0">
      <style>{`@page { size: A4 portrait; margin: 10mm; }`}</style>

      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm print:hidden">
        <BotaoImprimir />
        <Link href="/separacao" className="text-gray-500 underline">
          Voltar à Separação
        </Link>
        <span className="text-xs text-gray-500">A peça sai desta lista sozinha quando é conferida no pedido, na tela de Separação.</span>
      </div>

      <header className="mb-3 border-b-2 border-gray-900 pb-2">
        <div className="flex items-baseline justify-between gap-4">
          <h1 className="text-lg font-bold">Peças para produção{company?.name ? ` — ${company.name}` : ""}</h1>
          <span className="text-[11px] text-gray-600">emitida em {emitidaEm}</span>
        </div>
        <p className="text-[11px] text-gray-600">
          Peças de pedidos pagos que não tinha no estoque · {total} {total === 1 ? "peça" : "peças"} · {esperando}{" "}
          {esperando === 1 ? "pedido esperando" : "pedidos esperando"}
          {cortada && <b> · ATENÇÃO: a lista olhou só os {pedidos.length} pedidos mais antigos</b>}
        </p>
      </header>

      {porPeca.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-600">Nenhuma peça passada para a produção agora.</p>
      ) : (
        <>
          <h2 className="mb-1 text-sm font-bold">O que fazer (somado por peça)</h2>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={th}>Peça</th>
                <th className={`${th} w-[45mm]`}>Cor · tamanho</th>
                <th className={`${th} w-[14mm] text-right`}>Fazer</th>
                <th className={th}>Para os pedidos</th>
                <th className={`${th} w-[16mm] text-center`}>Pronto</th>
              </tr>
            </thead>
            <tbody>
              {porPeca.map((p) => (
                <tr key={p.chave} className="break-inside-avoid">
                  <td className={`${td} font-bold`}>{p.rotulo}</td>
                  <td className={td}>{p.detalhe}</td>
                  <td className={`${td} text-right text-sm font-bold`}>{p.quantidade}</td>
                  <td className={td}>{p.pedidos.filter((o) => o.quantidade > o.pronta).map((o) => `${o.numero} (${o.quantidade - o.pronta})`).join(", ")}</td>
                  <td className={td}></td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2 className="mb-1 mt-6 text-sm font-bold">O que cada pedido espera</h2>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-[18mm]`}>Pedido</th>
                <th className={`${th} w-[45mm]`}>Cliente</th>
                <th className={`${th} w-[18mm]`}>Pago em</th>
                <th className={th}>Peças na produção</th>
                <th className={`${th} w-[26mm]`}>Resto do pedido</th>
              </tr>
            </thead>
            <tbody>
              {comProducao.map((p) => (
                <tr key={p.id} className="break-inside-avoid">
                  <td className={`${td} font-bold`}>{p.numero}</td>
                  <td className={td}>
                    {p.cliente}
                    {p.vendedora && <span className="block text-[9px] text-gray-600">vend. {p.vendedora}</span>}
                  </td>
                  <td className={td}>{p.pagoEm ? diaParaTela(diaSP(p.pagoEm), agora) : "—"}</td>
                  <td className={td}>
                    {p.producao!.pecas.map((x) => (
                      <span key={x.variantId} className="block">
                        {x.quantidade}× {[x.rotulo, x.detalhe].filter(Boolean).join(" · ")}
                        {x.pronta > 0 && <b> — {x.pronta === x.quantidade ? "já pronta" : `${x.pronta} já pronta${x.pronta === 1 ? "" : "s"}`}, falta conferir</b>}
                      </span>
                    ))}
                  </td>
                  <td className={td}>{p.producao!.nadaParaSeparar ? "já conferido" : "ainda separando"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
