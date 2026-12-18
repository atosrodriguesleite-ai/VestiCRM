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

/* ---- ETAPA 2: o que o CATÁLOGO mostra e cobra por tamanho ---------------- */

/**
 * Os DOIS preços que valem para um tamanho (varejo e atacado), cada um pela
 * régua de `precoDoTamanho`. É o que se entrega a `catalogPrice` no lugar do
 * produto: a escolha entre varejo e atacado continua sendo a de sempre, só que
 * olhando o preço DESTE tamanho.
 */
export function precosDoTamanho(
  modelo: { retailPrice: number; wholesalePrice: number },
  variacao: { retailPrice?: number | null; wholesalePrice?: number | null } | null | undefined
): { retailPrice: number; wholesalePrice: number } {
  return {
    retailPrice: precoDoTamanho(modelo.retailPrice, variacao?.retailPrice),
    wholesalePrice: precoDoTamanho(modelo.wholesalePrice, variacao?.wholesalePrice),
  };
}

/** um tamanho como o card da vitrine o conhece (só o que a conta precisa) */
export type TamanhoComPreco = { size: string; available: boolean; preco?: number; precoCheio?: number };

/**
 * O preço de UM tamanho no card: o próprio, quando o servidor mandou; senão o
 * do modelo. Tamanho que o card não conhece (sacola velha no aparelho) vale o
 * do modelo — e o servidor recalcula de qualquer jeito ao receber (RN-009).
 */
export function precoNoCard(
  precoDoModelo: number,
  tamanhos: TamanhoComPreco[],
  size: string
): number {
  const proprio = tamanhos.find((t) => t.size === size)?.preco;
  return precoProprioValido(proprio) ? proprio : precoDoModelo;
}

/**
 * O preço que o CARD anuncia. Com tamanhos de preços diferentes, o card não
 * pode dizer um número só: diz "a partir de" o MENOR — e o menor entre os
 * tamanhos DISPONÍVEIS (anunciar R$ 79,90 com só o Plus de R$ 89,90 em
 * estoque seria prometer um preço que a cliente não consegue comprar). Sem
 * nenhum disponível, olha todos (o card já diz "indisponível").
 */
export function precoDoCard(
  precoDoModelo: number,
  tamanhos: TamanhoComPreco[],
  cheioDoModelo?: number | null
): { preco: number; cheio: number | null; varia: boolean } {
  const base = tamanhos.some((t) => t.available) ? tamanhos.filter((t) => t.available) : tamanhos;
  const linhas = base.map((t) => ({
    preco: precoProprioValido(t.preco) ? t.preco : precoDoModelo,
    cheio: precoProprioValido(t.preco) ? (t.precoCheio ?? null) : (cheioDoModelo ?? null),
  }));
  if (linhas.length === 0) return { preco: precoDoModelo, cheio: cheioDoModelo ?? null, varia: false };
  const menor = linhas.reduce((a, b) => (b.preco < a.preco ? b : a));
  return {
    preco: menor.preco,
    cheio: menor.cheio,
    varia: linhas.some((l) => !mesmoPreco(l.preco, menor.preco)),
  };
}

/**
 * Quanto vale a linha da sacola (uma cor, vários tamanhos): cada tamanho pelo
 * preço DELE. Em centavos inteiros por dentro, para a soma não deixar centavo
 * fantasma (3 × 19,90 em ponto flutuante dá 59,699999…).
 */
export function valorDaLinha(
  precoDoModelo: number,
  tamanhos: TamanhoComPreco[],
  quantidades: Record<string, number>
): number {
  let c = 0;
  for (const [size, q] of Object.entries(quantidades)) {
    if (!(q > 0)) continue;
    c += q * Math.round(precoNoCard(precoDoModelo, tamanhos, size) * 100);
  }
  return c / 100;
}

/* ---- ETAPA 3: a FICHA digita o preço por tamanho -------------------------- */

/**
 * O preço próprio que se GRAVA a partir do que a pessoa digitou: vazio (null)
 * tira o preço próprio; e o número IGUAL ao do modelo também — preço próprio
 * igual ao da peça não é preço próprio, e guardá-lo faria o tamanho ficar para
 * trás no dia em que o preço da peça mudasse.
 */
export function decidirPrecoProprio(digitado: number | null | undefined, doModelo: number): number | null {
  if (!precoProprioValido(digitado)) return null;
  return mesmoPreco(digitado, doModelo) ? null : centavos(digitado);
}

/** O preço próprio mudou? (nulo, zero e ausente são a mesma coisa: "segue o modelo") */
export function mudouPrecoProprio(atual: number | null | undefined, novo: number | null): boolean {
  const a = precoProprioValido(atual) ? centavos(atual) : null;
  if (a === null || novo === null) return a !== novo;
  return !mesmoPreco(a, novo);
}

/**
 * A variação NOVA herda o preço próprio do TAMANHO dela: com o "Plus" a
 * R$ 89,90 em todas as cores, a cor nova do Plus nasce a R$ 89,90 — nascer no
 * preço do modelo seria vender o Plus mais barato numa cor só, sem ninguém
 * ver. Só herda quando TODAS as irmãs do tamanho concordam; divergindo (preço
 * por cor), segue o modelo e a ficha mostra.
 */
export function precoHerdadoDoTamanho(
  irmas: readonly { size: string; retailPrice: number | null; wholesalePrice: number | null }[],
  size: string
): { retailPrice: number | null; wholesalePrice: number | null } {
  const doTamanho = irmas.filter((v) => v.size.trim() === size.trim());
  const comum = (campo: "retailPrice" | "wholesalePrice"): number | null => {
    if (doTamanho.length === 0) return null;
    const precos = doTamanho.map((v) => (precoProprioValido(v[campo]) ? Math.round(v[campo]! * 100) : null));
    return precos.every((p) => p !== null && p === precos[0]) ? precos[0]! / 100 : null;
  };
  return { retailPrice: comum("retailPrice"), wholesalePrice: comum("wholesalePrice") };
}

export type TamanhoDaFicha = {
  size: string;
  ids: string[];
  /** o preço próprio comum a todas as cores do tamanho (null = segue a peça) */
  varejo: number | null;
  atacado: number | null;
  /** as cores do tamanho têm preços próprios DIFERENTES entre si */
  varejoVaria: boolean;
  atacadoVaria: boolean;
};

/**
 * Os TAMANHOS da peça como a ficha os edita: a lojista pensa "o Plus custa
 * R$ 89,90", não "o Plus preto custa, o Plus branco custa" — um campo por
 * tamanho, que vale para todas as cores dele. Na ordem em que chegam.
 */
export function tamanhosDaFicha(
  variacoes: readonly { id: string; size: string; varejo: number | null; atacado: number | null }[]
): TamanhoDaFicha[] {
  const grupos = new Map<string, { id: string; varejo: number | null; atacado: number | null }[]>();
  for (const v of variacoes) {
    const size = v.size.trim();
    if (!grupos.has(size)) grupos.set(size, []);
    grupos.get(size)!.push(v);
  }
  return [...grupos].map(([size, vs]) => {
    const lado = (campo: "varejo" | "atacado") => {
      const precos = vs.map((v) => (precoProprioValido(v[campo]) ? Math.round(v[campo]! * 100) : null));
      const iguais = precos.every((p) => p === precos[0]);
      return { preco: iguais && precos[0] !== null ? precos[0] / 100 : null, varia: !iguais };
    };
    const varejo = lado("varejo");
    const atacado = lado("atacado");
    return {
      size,
      ids: vs.map((v) => v.id),
      varejo: varejo.preco,
      atacado: atacado.preco,
      varejoVaria: varejo.varia,
      atacadoVaria: atacado.varia,
    };
  });
}
