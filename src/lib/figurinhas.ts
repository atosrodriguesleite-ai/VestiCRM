import { createHash } from "node:crypto";
import sharp from "sharp";
import { db } from "./db";
import {
  ehWebp,
  webpAnimado,
  TETO_DE_BYTES,
  TETO_DE_FIGURINHAS,
  type RecusaDaFigurinha,
} from "./figurinhas-regra";

/**
 * FIGURINHAS DA LOJA (RN-119) — guardar e ler. Tudo recortado pela loja
 * (RN-013): quem chama passa o `companyId` da SESSÃO.
 */

function bytesDaDataUrl(v: string): Buffer | null {
  const m = /^data:[^,]*;base64,([\s\S]+)$/.exec(v);
  if (!m) return null;
  try {
    return Buffer.from(m[1], "base64");
  } catch {
    return null;
  }
}

/**
 * Deixa o arquivo no formato de figurinha: WebP que JÁ é figurinha passa como
 * está (a animada continua animada); qualquer outra imagem vira WebP de
 * 512 × 512 com fundo transparente, inteira (sem cortar).
 */
export async function prepararFigurinha(
  buf: Buffer,
  opcoes: { deMensagem?: boolean } = {}
): Promise<{ ok: true; webp: Buffer; animada: boolean } | { ok: false; motivo: RecusaDaFigurinha }> {
  if (ehWebp(buf)) {
    try {
      const meta = await sharp(buf).metadata();
      if (meta.format !== "webp" || !meta.width) return { ok: false, motivo: "nao-e-imagem" };
      // a que veio do WhatsApp já é figurinha; a que a pessoa SOBE só passa
      // como está se já tem a medida de figurinha (achado da revisão: a logo
      // em WebP 2000 × 800 era guardada retangular)
      if (opcoes.deMensagem || (meta.width === 512 && (meta.pageHeight ?? meta.height) === 512)) {
        if (buf.length > TETO_DE_BYTES) return { ok: false, motivo: "pesada" };
        return { ok: true, webp: buf, animada: webpAnimado(buf) };
      }
    } catch {
      return { ok: false, motivo: "nao-e-imagem" };
    }
  }
  try {
    const animada = webpAnimado(buf);
    const webp = await sharp(buf, { animated: animada })
      .rotate()
      .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 80 })
      .toBuffer();
    if (webp.length > TETO_DE_BYTES) return { ok: false, motivo: "pesada" };
    return { ok: true, webp, animada };
  } catch {
    return { ok: false, motivo: "nao-e-imagem" };
  }
}

export type FigurinhaDaLista = { id: string; animada: boolean; criadaPor: string | null; criadaPorId: string | null };

export async function listarFigurinhas(companyId: string): Promise<FigurinhaDaLista[]> {
  return db.figurinha.findMany({
    where: { companyId },
    orderBy: { createdAt: "desc" },
    take: TETO_DE_FIGURINHAS,
    select: { id: true, animada: true, criadaPor: true, criadaPorId: true },
  });
}

/**
 * Salva uma figurinha na coleção da loja. A mesma imagem salva de novo
 * devolve a que já existe (`jaExistia`) — nunca duas iguais.
 */
export async function salvarFigurinha(
  companyId: string,
  quem: { id: string; name: string },
  dataUrl: string,
  opcoes: { deMensagem?: boolean } = {}
): Promise<
  | { ok: true; figurinha: FigurinhaDaLista; jaExistia: boolean }
  | { ok: false; motivo: RecusaDaFigurinha }
> {
  const bruto = bytesDaDataUrl(dataUrl);
  if (!bruto || bruto.length === 0) return { ok: false, motivo: "nao-e-imagem" };
  const pronta = await prepararFigurinha(bruto, opcoes);
  if (!pronta.ok) return pronta;

  const hash = createHash("sha256").update(pronta.webp).digest("hex");
  const select = { id: true, animada: true, criadaPor: true, criadaPorId: true } as const;
  const igual = await db.figurinha.findUnique({ where: { companyId_hash: { companyId, hash } }, select });
  if (igual) return { ok: true, figurinha: igual, jaExistia: true };

  if ((await db.figurinha.count({ where: { companyId } })) >= TETO_DE_FIGURINHAS)
    return { ok: false, motivo: "teto" };

  try {
    const figurinha = await db.figurinha.create({
      data: {
        companyId,
        hash,
        animada: pronta.animada,
        bytes: pronta.webp.length,
        dataUrl: `data:image/webp;base64,${pronta.webp.toString("base64")}`,
        criadaPorId: quem.id,
        criadaPor: quem.name,
      },
      select,
    });
    return { ok: true, figurinha, jaExistia: false };
  } catch (e) {
    // duas pessoas salvando a mesma figurinha no mesmo segundo: fica uma só
    if ((e as { code?: string })?.code === "P2002") {
      const ja = await db.figurinha.findUnique({ where: { companyId_hash: { companyId, hash } }, select });
      if (ja) return { ok: true, figurinha: ja, jaExistia: true };
    }
    throw e;
  }
}
