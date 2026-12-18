/**
 * FIGURINHAS DA LOJA (RN-119) — a parte pura, que a tela também importa.
 *
 * A figurinha que chega da cliente já era gravada como IMAGEM com o texto
 * "[figurinha]" (o leitor do webhook). É essa a marca: nada de coluna nova na
 * mensagem, e a figurinha antiga do histórico vale igual.
 */

export const MARCADOR_DA_FIGURINHA = "[figurinha]";

/** teto de figurinhas salvas por loja (elas moram no banco, dívida nº 1) */
export const TETO_DE_FIGURINHAS = 120;
/** teto de peso de UMA figurinha: o do WhatsApp para a animada (500 KB), com folga */
export const TETO_DE_BYTES = 600 * 1024;
/**
 * a foto que a pessoa sobe para virar figurinha (antes de o servidor
 * converter). Viaja em base64 (+33%) e a porta recebe no máximo 4,5 MB.
 */
export const TETO_DO_ENVIO = 3_000_000;

export function ehFigurinha(m: { mediaType?: string | null; body?: string | null }): boolean {
  return m.mediaType === "IMAGE" && (m.body ?? "").trim() === MARCADOR_DA_FIGURINHA;
}

/** O conteúdo é WebP de verdade? ("RIFF" + tamanho + "WEBP") — nunca pelo rótulo. */
export function ehWebp(b: Uint8Array): boolean {
  return (
    b.length > 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  );
}

/** WebP animado: bloco VP8X com a bandeira de animação (bit 2 do byte 20). */
export function webpAnimado(b: Uint8Array): boolean {
  if (!ehWebp(b) || b.length < 21) return false;
  const vp8x = b[12] === 0x56 && b[13] === 0x50 && b[14] === 0x38 && b[15] === 0x58;
  return vp8x && (b[20] & 0x02) !== 0;
}

export type RecusaDaFigurinha = "nao-e-imagem" | "pesada" | "teto" | "sem-arquivo";

export function fraseDaRecusa(r: RecusaDaFigurinha): string {
  switch (r) {
    case "nao-e-imagem":
      return "Esse arquivo não é uma imagem que dê para virar figurinha.";
    case "pesada":
      return "Essa figurinha é pesada demais para guardar (o limite é 600 KB).";
    case "teto":
      return `A loja já tem ${TETO_DE_FIGURINHAS} figurinhas salvas. Apague alguma para salvar outra.`;
    case "sem-arquivo":
      return "O arquivo dessa figurinha ainda não chegou. Tente de novo em instantes.";
  }
}
