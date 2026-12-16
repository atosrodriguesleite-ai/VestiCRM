/**
 * RN-118 · PREÇO PRÓPRIO POR TAMANHO — a parte PURA, sem banco.
 *
 * Pedido do dono (16/12/2026), com os prints da Entre Linhas: na Nuvemshop o
 * "Top Kesia" custa R$ 79,90 no "Único 36/42" e R$ 89,90 no "Plus 44/48". Aqui
 * o preço morava só no MODELO (`Product.retailPrice`), e isso tinha dois
 * defeitos calados:
 *  • a sincronização gravava no modelo o preço de CADA variação, uma por cima
 *    da outra — valia o da última lida, e o número mudava de rodada em rodada;
 *  • mexer no varejo aqui mandava o MESMO número para todas as variações de lá
 *    (RN-057) e achatava o preço que a lojista tinha montado na loja online.
 *
 * A régua: o preço do modelo continua sendo o preço da peça; a variação pode
 * ter um preço PRÓPRIO (`ProductVariant.retailPrice` / `wholesalePrice`), que é
 * a exceção. Nulo = segue o modelo. Toda leitura passa por `precoDoTamanho`.
 */

const centavos = (v: number) => Math.round(v * 100) / 100;

/** Dois preços são o mesmo quando diferem em menos de meio centavo. */
export const mesmoPreco = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Preço próprio só vale se for um número maior que zero — zero não é preço. */
export function precoProprioValido(proprio: number | null | undefined): proprio is number {
  return typeof proprio === "number" && Number.isFinite(proprio) && proprio > 0;
}

/**
 * O preço que VALE para um tamanho: o próprio, quando existe; senão o do
 * modelo. É a única conta de "quanto custa este tamanho".
 */
export function precoDoTamanho(doModelo: number, proprio: number | null | undefined): number {
  return precoProprioValido(proprio) ? centavos(proprio) : doModelo;
}

/**
 * O preço do MODELO a partir dos preços dos tamanhos: o da MAIORIA. Assim
 * "P, M e G a R$ 10 e GG a R$ 12" dá modelo R$ 10 com um preço próprio só.
 * No EMPATE (grade de dois tamanhos é sempre empate) fica o `preferido`, que
 * é o preço que o modelo já tem — trocar ali desfaria o número que a lojista
 * digitou na ficha (achado da revisão); se ele não está entre os empatados,
 * o MENOR. Em nenhum caso a ordem de leitura decide (era ela que decidia, e
 * o preço trocava a cada rodada).
 * Sem nenhum preço maior que zero, `null`: não há o que decidir.
 */
export function precoDaMaioria(precos: number[], preferido?: number): number | null {
  const vezes = new Map<number, number>();
  for (const p of precos) {
    if (!(p > 0) || !Number.isFinite(p)) continue;
    const c = Math.round(p * 100);
    vezes.set(c, (vezes.get(c) ?? 0) + 1);
  }
  if (vezes.size === 0) return null;
  const maior = Math.max(...vezes.values());
  const empatados = [...vezes].filter(([, n]) => n === maior).map(([c]) => c);
  const doModelo = preferido !== undefined && preferido > 0 ? Math.round(preferido * 100) : null;
  if (doModelo !== null && empatados.includes(doModelo)) return doModelo / 100;
  return Math.min(...empatados) / 100;
}

export type VariacaoParaConciliar = {
  id: string;
  /** o varejo próprio gravado hoje (nulo = segue o modelo) */
  proprio: number | null;
  /**
   * tem vínculo com uma variação da Nuvemshop que AINDA CONTA: a vinculada ao
   * produto de lá desta rodada que NÃO veio nela é vínculo órfão (apagada lá,
   * esperando a conferência soltar) — quem chama a passa como `false`, senão
   * o preço velho dela votava na maioria (achado da revisão)
   */
  vinculada: boolean;
  /** o preço que a Nuvemshop mostrou para ela NESTA rodada (ausente = não veio) */
  visto?: number;
};

/**
 * CONCILIA o varejo de UM produto daqui com o que a Nuvemshop mostrou.
 *
 * Quem manda no varejo da peça vinculada é a Nuvemshop (RN-057), variação a
 * variação. A rodada vê só as variações de UM produto de lá, e um produto
 * daqui pode juntar vários de lá — então o preço das que não vieram agora é o
 * que está guardado (o que a Nuvemshop disse da última vez).
 *
 *  • o modelo fica com o preço da MAIORIA das variações vinculadas (no
 *    empate, o que ele já tem);
 *  • a vinculada que custa diferente ganha preço próprio; a que custa igual
 *    ao modelo fica SEM preço próprio (segue o modelo);
 *  • a variação SEM vínculo não é tocada: sem preço próprio ela segue o
 *    modelo (como sempre foi), e o preço próprio dela é da loja.
 *
 * Devolve só o que MUDA — rodada sem novidade não grava nada.
 */
export function conciliarPrecosDeLa(
  modelo: number,
  variacoes: VariacaoParaConciliar[]
): { modelo: number | null; proprios: { id: string; proprio: number | null }[] } {
  const vistoValido = (v: VariacaoParaConciliar) => typeof v.visto === "number" && v.visto > 0;
  const deLa = variacoes.filter((v) => v.vinculada || vistoValido(v));
  const efetivo = (v: VariacaoParaConciliar) =>
    vistoValido(v) ? centavos(v.visto!) : precoDoTamanho(modelo, v.proprio);
  const base = precoDaMaioria(deLa.map(efetivo), modelo);
  if (base === null) return { modelo: null, proprios: [] };

  const proprios: { id: string; proprio: number | null }[] = [];
  for (const v of deLa) {
    const preco = efetivo(v);
    // sem preço nenhum (modelo zerado e nada visto): não há o que gravar
    if (!(preco > 0)) continue;
    const desejado = mesmoPreco(preco, base) ? null : preco;
    const atual = precoProprioValido(v.proprio) ? centavos(v.proprio) : null;
    const igual = desejado === null ? v.proprio === null : atual !== null && mesmoPreco(atual, desejado);
    if (!igual) proprios.push({ id: v.id, proprio: desejado });
  }
  return { modelo: mesmoPreco(base, modelo) ? null : base, proprios };
}

export type EnvioDePreco = { variantId: string; nsProductId: string; nsVariantId: string; preco: number };

/**
 * O que MANDAR para a Nuvemshop: cada variação vinculada com o preço DELA
 * (RN-057 mandava o do modelo para todas, e achatava o preço por tamanho).
 * É também a régua de QUEM conta na confirmação do envio — as duas pontas
 * leem a mesma lista, senão a variação que não se manda prendia a fila.
 */
export function precosParaEnviar(produto: {
  retailPrice: number;
  nuvemshopId: string | null;
  variants: { id: string; retailPrice: number | null; nuvemshopId: string | null; nuvemshopProductId: string | null }[];
}): EnvioDePreco[] {
  const envios: EnvioDePreco[] = [];
  for (const v of produto.variants) {
    const nsProductId = v.nuvemshopProductId ?? produto.nuvemshopId;
    if (!v.nuvemshopId || !nsProductId) continue;
    envios.push({
      variantId: v.id,
      nsProductId,
      nsVariantId: v.nuvemshopId,
      preco: precoDoTamanho(produto.retailPrice, v.retailPrice),
    });
  }
  return envios;
}
