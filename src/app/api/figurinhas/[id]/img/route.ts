import { NextResponse } from "next/server";
import { requireUser, AuthError } from "@/lib/auth";
import { db } from "@/lib/db";
import { ehWebp } from "@/lib/figurinhas-regra";

/**
 * A imagem de UMA figurinha da loja (RN-119), para a grade. Privada (login e
 * loja da sessão) e imutável: a figurinha nunca muda, só é apagada.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const fig = await db.figurinha.findFirst({
      where: { id, companyId: user.companyId },
      select: { dataUrl: true },
    });
    const m = fig ? /^data:image\/webp;base64,([\s\S]+)$/.exec(fig.dataUrl) : null;
    const buf = m ? Buffer.from(m[1], "base64") : null;
    if (!buf || !ehWebp(buf))
      return NextResponse.json({ error: "Figurinha não encontrada" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(buf.byteLength),
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
