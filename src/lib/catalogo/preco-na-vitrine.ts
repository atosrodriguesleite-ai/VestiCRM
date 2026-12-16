/**
 * O PREÇO DE CADA TAMANHO NA VITRINE (RN-118, etapa 2) — a conta dos DOIS
 * produtores do catálogo público (o normal/tabela e o de campanha).
 *
 * O modelo tem o preço da peça; o tamanho pode ter o dele. A vitrine só
 * recebe o preço do tamanho quando ele DIFERE do preço do modelo nesta visita
 * — a loja que não usa preço por tamanho não ganha um byte a mais na página,
 * e a tela dela não muda em nada.
 *
 * Quem decide é sempre o servidor: varejo ou atacado pelo modo da visita
 * (`catalogPrice`, a régua de sempre), depois o desconto que estiver valendo.
 * A porta do pedido refaz a MESMA conta ao receber (RN-009).
 */

import { catalogPrice } from "@/lib/orders";
import { mesmoPreco, precosDoTamanho } from "@/lib/preco-por-tamanho";

export type PrecosDoTamanhoNaVitrine = {
  /** o preço DESTE tamanho nesta visita, já com desconto — só quando difere do modelo */
  preco?: number;
  /** o preço cheio deste tamanho, quando há desconto valendo (vai riscado) */
  precoCheio?: number;
  /** o atacado deste tamanho, já com desconto — só quando difere do modelo */
  atacado?: number;
};

export function precosDoTamanhoNaVitrine(
  modelo: { retailPrice: number; wholesalePrice: number },
  variacao: { retailPrice?: number | null; wholesalePrice?: number | null },
  {
    modo,
    comDesconto,
    temDesconto,
  }: {
    /** "ATACADO" | "VAREJO" — o modo desta visita */
    modo: string | null | undefined;
    /** o desconto desta visita (campanha), a MESMA função que o modelo usa */
    comDesconto: (v: number) => number;
    temDesconto: boolean;
  }
): PrecosDoTamanhoNaVitrine {
  const doTamanho = precosDoTamanho(modelo, variacao);
  const cheio = catalogPrice(doTamanho, modo);
  const saida: PrecosDoTamanhoNaVitrine = {};
  if (!mesmoPreco(cheio, catalogPrice(modelo, modo))) {
    saida.preco = comDesconto(cheio);
    if (temDesconto) saida.precoCheio = cheio;
  }
  if (doTamanho.wholesalePrice > 0 && !mesmoPreco(doTamanho.wholesalePrice, modelo.wholesalePrice)) {
    saida.atacado = comDesconto(doTamanho.wholesalePrice);
  }
  return saida;
}
