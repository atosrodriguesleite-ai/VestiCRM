/**
 * Os TEXTOS que viajam na etiqueta do Melhor Envio — complemento do endereço
 * e observação para a transportadora. Puro (sem banco), porque a tela do
 * pedido usa a MESMA régua para mostrar o que vai sair antes de comprar.
 *
 * Por que existe (relato do dono, 01/12/2026, print do painel do Melhor
 * Envio): o complemento da cliente "Portao de carr, ao lado da 9da" (30
 * letras) voltou recusado com "Reduza o número de caracteres". O complemento
 * da etiqueta tem teto curto — o guia de endereçamento dos Correios dá 20
 * caracteres ao complemento do logradouro — e a ficha da cliente aceita 120.
 * Mandar inteiro derrubava a compra; cortar calado sumia com a referência que
 * ajuda o carteiro. Então: o complemento sai com até 20, cortado na palavra,
 * e o texto COMPLETO vai na observação para a transportadora (a não ser que a
 * pessoa escreva outra coisa ali — a observação digitada é decisão dela).
 */

/** teto do complemento na etiqueta (Correios: 20 caracteres) */
export const COMPLEMENTO_MAX = 20;
/** teto da observação para a transportadora — o Melhor Envio diz só que é
 *  "limitado"; 100 cabe numa linha de referência e não estoura a etiqueta */
export const OBSERVACAO_MAX = 100;

function limpar(texto: string | null | undefined): string {
  return (texto ?? "").replace(/\s+/g, " ").trim();
}

/** corta no espaço mais próximo do teto (sem deixar pontuação pendurada);
 *  palavra única maior que o teto é cortada no teto */
function cortarNaPalavra(texto: string, teto: number): string {
  if (texto.length <= teto) return texto;
  const bruto = texto.slice(0, teto);
  const espaco = bruto.lastIndexOf(" ");
  const corte = espaco >= Math.floor(teto / 2) ? bruto.slice(0, espaco) : bruto;
  return corte.replace(/[\s,;.\-–—/]+$/, "");
}

/** O complemento que vai na etiqueta, e se ele foi encurtado. */
export function complementoDaEtiqueta(complemento: string | null | undefined): {
  texto: string;
  encurtado: boolean;
} {
  const limpo = limpar(complemento);
  const texto = cortarNaPalavra(limpo, COMPLEMENTO_MAX);
  return { texto, encurtado: texto !== limpo };
}

/**
 * A observação para a transportadora: a que veio da tela manda — inclusive
 * VAZIA (quem apagou o texto sugerido decidiu não mandar nada). Só quando a
 * tela não disse nada (`undefined`/`null`) e o complemento foi encurtado vai
 * o complemento COMPLETO (é a referência que o corte tirou da etiqueta).
 * Nada a dizer = string vazia (o campo não vai).
 */
export function observacaoDaEtiqueta(
  daTela: string | null | undefined,
  complemento: string | null | undefined
): string {
  if (daTela != null) return limpar(daTela).slice(0, OBSERVACAO_MAX).trim();
  const c = complementoDaEtiqueta(complemento);
  if (!c.encurtado) return "";
  return limpar(complemento).slice(0, OBSERVACAO_MAX).trim();
}

/**
 * A recusa do Melhor Envio que pede o ARQUIVO XML da nota (algumas
 * transportadoras, como a Azul, não aceitam só a chave de acesso): "Anexar
 * arquivo XML da nota fiscal é obrigatória para esta transportadora em envios
 * comerciais".
 */
export function recusaPedeXmlDaNota(mensagem: string): boolean {
  return /\bxml\b/i.test(mensagem) && /nota|nf-?e|invoice/i.test(mensagem);
}
