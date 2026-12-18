import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, AuthError } from "@/lib/auth";
import { db } from "@/lib/db";
import { conversationScope } from "@/lib/scope";
import { listarFigurinhas, salvarFigurinha } from "@/lib/figurinhas";
import { ehFigurinha, fraseDaRecusa, TETO_DO_ENVIO } from "@/lib/figurinhas-regra";

/**
 * FIGURINHAS DA LOJA (RN-119). A coleção é da loja: toda a equipe vê, salva e
 * usa. A loja vem SEMPRE da sessão (RN-013).
 */
export async function GET() {
  try {
    const user = await requireUser();
    const figurinhas = await listarFigurinhas(user.companyId);
    return NextResponse.json({ figurinhas }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}

// dois jeitos de salvar: a figurinha de uma MENSAGEM da conversa (recebida ou
// enviada) ou uma IMAGEM que a pessoa sobe (o servidor a converte)
const schema = z.union([
  z.object({ messageId: z.string().min(1).max(60) }).strict(),
  z.object({ dataUrl: z.string().min(30).max(TETO_DO_ENVIO * 1.4) }).strict(),
]);

export const maxDuration = 30;
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });

    let dataUrl: string;
    if ("messageId" in parsed.data) {
      // só de conversa que a pessoa ENXERGA (a régua da porta de mídia)
      const msg = await db.message.findFirst({
        where: { id: parsed.data.messageId, conversation: conversationScope(user) },
        select: { mediaUrl: true, mediaType: true, body: true },
      });
      if (!msg || !ehFigurinha(msg))
        return NextResponse.json({ error: "Essa mensagem não é uma figurinha." }, { status: 404 });
      if (!msg.mediaUrl?.startsWith("data:"))
        return NextResponse.json({ error: fraseDaRecusa("sem-arquivo") }, { status: 409 });
      dataUrl = msg.mediaUrl;
    } else {
      dataUrl = parsed.data.dataUrl;
    }

    const r = await salvarFigurinha(user.companyId, { id: user.id, name: user.name }, dataUrl, {
      deMensagem: "messageId" in parsed.data,
    });
    if (!r.ok)
      return NextResponse.json(
        { error: fraseDaRecusa(r.motivo) },
        { status: r.motivo === "teto" ? 409 : 422 }
      );
    return NextResponse.json({ figurinha: r.figurinha, jaExistia: r.jaExistia }, { status: r.jaExistia ? 200 : 201 });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
