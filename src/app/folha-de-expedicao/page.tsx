import Link from "next/link";
import { db } from "@/lib/db";
import { porteiraEtiquetasTela } from "@/lib/etiquetas/gate";
import { pedidosNaLoja } from "@/lib/etiquetas/separacao";
import { DIAS_DE_ALERTA, diaParaTela, diasEsperando, pagoHoje, situacaoDaPrevisao } from "@/lib/etiquetas/expedicao-regra";
import { brl } from "@/lib/format";
import { diaSP } from "@/lib/dia";
import { BotaoImprimir } from "../contagem-de-estoque/botao-imprimir";

export const dynamic = "force-dynamic";

/**
 * FOLHA DA EXPEDIÇÃO (RN-115) — página para imprimir em A4 deitado (pedido
 * do dono, 10/12/2026). Fica FORA da área com menu, como a folha de contagem:
 * o que sai no papel é só a folha. A porteira é a da Separação (módulo
 * Etiquetas, toda a equipe) e os pedidos são os que a pessoa enxerga (RN-007).
 *
 * Cada linha é um pedido PAGO que ainda está na loja, do pago há mais tempo
 * para o mais novo, com a data do pagamento e há quantos dias espera. A
 * previsão de envio e a transportadora saem PREENCHIDAS com o que a
 * expedição marcou na tela e EM BRANCO no resto, para completar à caneta —
 * o que for escrito no papel só vale para o sistema depois de digitado lá.
 */
export default async function FolhaDeExpedicaoPage({ searchParams }: { searchParams: Promise<{ so?: string }> }) {
  const user = await porteiraEtiquetasTela();
  const sp = await searchParams;
  const soASeparar = sp.so === "separar";
  const agora = new Date();
  const [{ pedidos, cortada }, company] = await Promise.all([
    pedidosNaLoja(user, { soASeparar }),
    db.company.findUnique({ where: { id: user.companyId }, select: { name: true } }),
  ]);
  const totalPecas = pedidos.reduce((s, p) => s + p.pecas, 0);
  const emitidaEm = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(agora);

  const th = "border border-gray-700 px-1.5 py-1 text-left text-[9px] font-bold uppercase";
  const td = "border border-gray-700 px-1.5 py-1.5 text-[11px] align-top";
  // "08/12": o dia de São Paulo, curto para caber na coluna
  const diaCurto = (d: Date) => diaParaTela(diaSP(d), agora);
  const branco = <span className="text-gray-400">___/___</span>;

  return (
    <div className="mx-auto max-w-[297mm] bg-white p-8 text-gray-900 print:p-0">
      <style>{`@page { size: A4 landscape; margin: 8mm; }`}</style>

      {/* controles — somem no papel */}
      <form method="get" className="mb-5 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          <select name="so" defaultValue={soASeparar ? "separar" : ""} className="rounded-lg border border-gray-300 bg-white px-2 py-1.5">
            <option value="">Todos os pedidos pagos que estão na loja</option>
            <option value="separar">Só os que ainda falta separar</option>
          </select>
          <button type="submit" className="rounded-xl border border-gray-300 bg-white px-4 py-2 font-medium hover:bg-gray-100">
            Atualizar a folha
          </button>
          <BotaoImprimir />
          <Link href="/separacao" className="text-gray-500 underline">
            Voltar à Separação
          </Link>
        </div>
        <p className="mt-3 text-xs text-gray-500">
          A previsão de envio e a transportadora saem preenchidas com o que foi marcado na tela de Separação. O que você escrever à
          caneta <b>não entra no sistema sozinho</b> — passe para a tela depois, para a equipe inteira enxergar.
        </p>
      </form>

      <header className="mb-3 border-b-2 border-gray-900 pb-2">
        <div className="flex items-baseline justify-between gap-4">
          <h1 className="text-lg font-bold">Folha da expedição{company?.name ? ` — ${company.name}` : ""}</h1>
          <span className="text-[11px] text-gray-600">emitida em {emitidaEm}</span>
        </div>
        <p className="text-[11px] text-gray-600">
          {soASeparar ? "Pedidos pagos que falta separar" : "Pedidos pagos que ainda estão na loja"} · {pedidos.length}{" "}
          {pedidos.length === 1 ? "pedido" : "pedidos"} · {totalPecas} {totalPecas === 1 ? "peça" : "peças"} · do pago há mais tempo
          para o mais novo
          {cortada && <b> · ATENÇÃO: a folha mostra só os {pedidos.length} mais antigos</b>}
        </p>
        <p className="mt-2 text-[11px]">Responsável: ______________________ &nbsp; Data: ___/___/______</p>
      </header>

      {pedidos.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-600">Nenhum pedido pago esperando na loja agora.</p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={`${th} w-[18mm]`}>Pedido</th>
              <th className={th}>Cliente</th>
              <th className={`${th} w-[34mm]`}>Destino</th>
              <th className={`${th} w-[12mm] text-right`}>Peças</th>
              <th className={`${th} w-[18mm]`}>Pago em</th>
              <th className={`${th} w-[18mm]`}>Espera</th>
              <th className={`${th} w-[20mm]`}>Frete</th>
              <th className={`${th} w-[18mm]`}>Separado</th>
              <th className={`${th} w-[24mm]`}>Previsão de envio</th>
              <th className={`${th} w-[42mm]`}>Transportadora</th>
              <th className={`${th} w-[22mm]`}>Enviado em</th>
              <th className={`${th} w-[10mm] text-center`}>OK</th>
            </tr>
          </thead>
          <tbody>
            {pedidos.map((p) => {
              const dias = diasEsperando(p.pagoEm, agora);
              const vencida = situacaoDaPrevisao(p.previsaoEnvio, agora) === "vencida";
              const transportadora = p.etiqueta ?? p.transportadora;
              return (
                <tr key={p.id} className="break-inside-avoid">
                  <td className={`${td} font-bold`}>{p.numero}</td>
                  <td className={td}>
                    {p.cliente}
                    {p.vendedora && <span className="block text-[9px] text-gray-600">vend. {p.vendedora}</span>}
                  </td>
                  <td className={td}>{p.destino ?? ""}</td>
                  <td className={`${td} text-right`}>{p.pecas}</td>
                  <td className={td}>{p.pagoEm ? diaCurto(p.pagoEm) : "—"}</td>
                  <td className={`${td} ${dias !== null && dias >= DIAS_DE_ALERTA ? "font-bold" : ""}`}>
                    {dias === null ? "—" : dias === 0 ? (pagoHoje(p.pagoEm, agora) ? "hoje" : "< 1 útil") : `${dias} ${dias === 1 ? "útil" : "úteis"}`}
                  </td>
                  <td className={td}>{p.frete.gratis ? "GRÁTIS" : p.frete.valor > 0 ? brl(p.frete.valor) : ""}</td>
                  <td className={td}>{p.separadoEm ? diaCurto(p.separadoEm) : "não"}</td>
                  <td className={`${td} ${vencida ? "font-bold" : ""}`}>
                    {p.previsaoEnvio ? (
                      <>
                        {diaParaTela(p.previsaoEnvio, agora)}
                        {vencida && <span className="block text-[9px]">ATRASADO</span>}
                      </>
                    ) : (
                      branco
                    )}
                  </td>
                  <td className={td}>
                    {transportadora}
                    {p.etiqueta && <span className="block text-[9px] text-gray-600">etiqueta comprada</span>}
                  </td>
                  <td className={td}>{branco}</td>
                  <td className={td}></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-[9px] text-gray-600">
        &quot;Espera&quot; = dias úteis (segunda a sexta) desde o pagamento. Campos em branco: preencher à caneta e depois passar para a tela de Separação.
      </p>
    </div>
  );
}
