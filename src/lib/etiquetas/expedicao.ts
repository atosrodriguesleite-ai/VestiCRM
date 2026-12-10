import { db } from "../db";
import type { SessionUser } from "../auth";
import { orderScope } from "../scope";
import { orderStatusLabel } from "../orders";
import { STATUS_NA_FILA } from "./separacao-regra";
import { travarPedido } from "./separacao";
import { diaDaPrevisao, fraseDaMudanca, lerPrevisaoDeEnvio, lerTransportadora } from "./expedicao-regra";

export type PlanoDeEnvio = { previsao: string | null; transportadora: string | null };

/**
 * GRAVAR O PLANO DE ENVIO (RN-115): a expedição decide QUANDO o pacote sai
 * e POR ONDE. Campo ausente (`undefined`) fica como está; vazio/null tira.
 *
 *   • só pedido que a pessoa enxerga (RN-007) e da loja dela (RN-013);
 *   • só pedido pago que ainda está NA LOJA — depois que saiu, plano não é
 *     mais assunto (o envio de verdade mora em `Shipping`);
 *   • o que mudou fica no histórico do pedido, com quem mudou — número e
 *     registro na MESMA transação;
 *   • nada mudou → não grava nem registra (o histórico não vira ruído).
 */
export async function gravarPlanoDeEnvio(
  user: SessionUser,
  orderId: string,
  entrada: { previsao?: string | null; transportadora?: string | null },
  agora: Date = new Date()
): Promise<({ ok: true } & PlanoDeEnvio) | { erro: string; status: 400 | 404 | 409 }> {
  const transportadora = entrada.transportadora === undefined ? null : lerTransportadora(entrada.transportadora);
  if (transportadora && !transportadora.ok) return { erro: transportadora.erro, status: 400 };
  // a forma da data se confere já; "já passou" depende da que está gravada
  // (a mesma data, mesmo vencida, não é recusada) e por isso é conferida lá dentro
  if (entrada.previsao !== undefined) {
    const forma = lerPrevisaoDeEnvio(entrada.previsao, agora, (entrada.previsao ?? "").trim());
    if (!forma.ok) return { erro: forma.erro, status: 400 };
  }

  return db.$transaction(async (tx) => {
    // a fila por pedido da Separação: duas pessoas salvando juntas entram uma
    // de cada vez, e o "era X" do histórico é sempre o valor de verdade
    await travarPedido(tx, orderId);
    const pedido = await tx.order.findFirst({
      where: { ...orderScope(user), id: orderId },
      select: { status: true, previsaoEnvioEm: true, transportadoraPrevista: true },
    });
    if (!pedido) return { erro: "Pedido não encontrado.", status: 404 } as const;
    const previsao =
      entrada.previsao === undefined ? null : lerPrevisaoDeEnvio(entrada.previsao, agora, diaDaPrevisao(pedido.previsaoEnvioEm));
    if (previsao && !previsao.ok) return { erro: previsao.erro, status: 400 } as const;
    if (!(STATUS_NA_FILA as readonly string[]).includes(pedido.status)) {
      return {
        erro: `Este pedido não está mais na loja (está "${orderStatusLabel[pedido.status] ?? pedido.status}"). Nada foi alterado.`,
        status: 409,
      } as const;
    }
    const antes: PlanoDeEnvio = { previsao: diaDaPrevisao(pedido.previsaoEnvioEm), transportadora: pedido.transportadoraPrevista };
    const depois: PlanoDeEnvio = {
      previsao: previsao ? previsao.dia : antes.previsao,
      transportadora: transportadora ? transportadora.nome : antes.transportadora,
    };
    const frase = fraseDaMudanca(antes, depois, user.name, agora);
    if (!frase) return { ok: true, ...antes } as const;
    // condicionado ao status NO MESMO comando: o pedido enviado ou cancelado
    // entre a leitura e a escrita não ganha plano nem linha no histórico
    const gravou = await tx.order.updateMany({
      where: { id: orderId, companyId: user.companyId, status: { in: [...STATUS_NA_FILA] } },
      data: {
        ...(previsao ? { previsaoEnvioEm: previsao.data } : {}),
        ...(transportadora ? { transportadoraPrevista: transportadora.nome } : {}),
      },
    });
    if (gravou.count === 0) return { erro: "O pedido saiu da loja enquanto você editava. Nada foi alterado.", status: 409 } as const;
    await tx.orderEvent.create({ data: { orderId, type: "ENVIO", description: frase, userId: user.id } });
    return { ok: true, ...depois } as const;
  });
}
