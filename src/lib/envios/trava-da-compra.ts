import { db } from "@/lib/db";

/**
 * TRAVA DA COMPRA DA ETIQUETA (RN-016): uma compra por pedido de cada vez.
 *
 * A compra são várias idas ao Melhor Envio (carrinho, pagar, gerar) e só no
 * fim a etiqueta fica gravada aqui. Sem trava, duas abas passam as duas pela
 * conferência "este pedido já tem etiqueta?" e pagam duas. E a limpeza da
 * sobra do carrinho (a nota que "já está em outro item") tiraria o item que a
 * OUTRA compra acabou de criar e ainda ia pagar.
 *
 * O carimbo é tomado numa instrução só, condicionada no banco; esquecido
 * (a função foi cortada), vence sozinho — o prazo é MAIOR que o teto da rota.
 */
export const MS_DA_TRAVA = 6 * 60 * 1000;

/** Toma a trava; `false` = outra compra deste pedido está em andamento. */
export async function tomarTravaDaCompra(
  orderId: string,
  companyId: string,
  agora: Date = new Date()
): Promise<boolean> {
  const r = await db.order.updateMany({
    where: {
      id: orderId,
      companyId,
      OR: [
        { etiquetaCompraEm: null },
        { etiquetaCompraEm: { lt: new Date(agora.getTime() - MS_DA_TRAVA) } },
      ],
    },
    data: { etiquetaCompraEm: agora },
  });
  return r.count === 1;
}

/** Solta a trava. Nunca lança: a etiqueta já está gravada (ou nada foi pago). */
export async function soltarTravaDaCompra(orderId: string): Promise<void> {
  await db.order
    .updateMany({ where: { id: orderId }, data: { etiquetaCompraEm: null } })
    .catch(() => {});
}
