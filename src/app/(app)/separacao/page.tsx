import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isManagerUp } from "@/lib/scope";
import { filaDeSeparacao, type PedidoNaFila } from "@/lib/etiquetas/separacao";
import { SeparacaoView } from "./separacao-view";

export const dynamic = "force-dynamic";

/** Datas viram texto ISO para atravessar a fronteira servidor → navegador. */
function paraTela(linhas: PedidoNaFila[]) {
  return linhas.map((l) => ({
    ...l,
    pagoEm: l.pagoEm?.toISOString() ?? null,
    separadoEm: l.separadoEm?.toISOString() ?? null,
    emAndamento: l.emAndamento ? { ...l.emAndamento, desde: l.emAndamento.desde.toISOString() } : null,
  }));
}

/** A FILA DE SEPARAÇÃO (RN-060). A chave do módulo já foi conferida no layout. */
export default async function SeparacaoPage() {
  const user = await requireUser();
  // o atalho "Cotar e comprar etiqueta" só faz sentido onde a compra existe:
  // loja com o módulo Envios, Melhor Envio conectado e pessoa que pode comprar
  const [fila, loja, melhorEnvio] = await Promise.all([
    filaDeSeparacao(user),
    db.company.findUnique({ where: { id: user.companyId }, select: { shippingEnabled: true } }),
    db.melhorEnvioConnection.findUnique({ where: { companyId: user.companyId }, select: { id: true } }),
  ]);
  const atalhoDeCompra = Boolean(loja?.shippingEnabled && melhorEnvio) && isManagerUp(user);
  return (
    <div>
      <PageHeader title="Separação" subtitle="Do pagamento até a saída do pacote: separar, marcar quando sai e por onde, e imprimir a etiqueta." />
      <SeparacaoView
        aSeparar={paraTela(fila.aSeparar)}
        separados={paraTela(fila.separados)}
        cortada={fila.cortada}
        aguardandoCortada={fila.aguardandoCortada}
        enviadosCortados={fila.enviadosCortados}
        agora={new Date().toISOString()}
        atalhoDeCompra={atalhoDeCompra}
      />
    </div>
  );
}
