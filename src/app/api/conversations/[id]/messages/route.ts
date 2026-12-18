import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, AuthError } from "@/lib/auth";
import { db } from "@/lib/db";
import { sendMessage } from "@/lib/comm/engine";
import { concluirTarefasDeContato } from "@/lib/contato-feito";
import { conversationScope } from "@/lib/scope";
import { MARCADOR_DA_FIGURINHA } from "@/lib/figurinhas-regra";

const schema = z.object({
  body: z.string().min(1),
  kind: z.enum(["TEXT", "NOTE"]).default("TEXT"),
  mediaType: z
    .enum(["TEXT", "IMAGE", "AUDIO", "DOCUMENT", "VIDEO", "TEMPLATE"])
    .default("TEXT"),
  // teto folgado (o corte real do servidor é ~4,5 MB): rejeita cedo um
  // payload absurdo em vez de deixá-lo ocupar a função inteira
  mediaUrl: z.string().max(6_000_000).optional(),
  fileName: z.string().optional(),
  replyToId: z.string().optional(),
  // RN-119: mandar uma figurinha SALVA da loja. A tela manda só o id: a
  // imagem sai do banco, recortada pela loja, nunca do navegador.
  figurinhaId: z.string().max(60).optional(),
});

/**
 * Envio de mensagem — passa SEMPRE pela Communication Engine.
 * A tela não conhece o provedor: Mock hoje, Cloud API amanhã, mesma rota.
 *
 * maxDuration: áudio/vídeo sobem em base64 e o servidor Evolution ainda
 * converte o arquivo — no limite padrão a função era morta NO MEIO do envio
 * (o áudio chegava no cliente, mas a tela mostrava erro).
 */
export const maxDuration = 60;
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    // ESCOPO: vendedora só envia na conversa dela ou na fila (mesma régua da
    // leitura). Sem isto, uma conversa transferida que "lingava" na tela dela
    // ainda aceitava envio/edição (auditoria 07/08/2026).
    const podeVer = await db.conversation.findFirst({
      where: { id, ...conversationScope(user) },
      select: { id: true },
    });
    if (!podeVer) {
      return NextResponse.json(
        { error: "Esta conversa não está mais com você." },
        { status: 403 }
      );
    }

    // O "Reenviar" de uma bolha que nem chegou ao servidor manda o LINK da
    // figurinha no lugar do id (achado da revisão): o link vira id aqui.
    const doLink = /^\/api\/figurinhas\/([A-Za-z0-9_-]{1,60})\/img$/.exec(parsed.data.mediaUrl ?? "");
    if (!parsed.data.figurinhaId && doLink) parsed.data.figurinhaId = doLink[1];

    if (parsed.data.figurinhaId) {
      const fig = await db.figurinha.findFirst({
        where: { id: parsed.data.figurinhaId, companyId: user.companyId },
        select: { dataUrl: true },
      });
      if (!fig)
        return NextResponse.json(
          { error: "Essa figurinha não existe mais. Atualize a lista." },
          { status: 404 }
        );
      parsed.data.kind = "TEXT";
      parsed.data.body = MARCADOR_DA_FIGURINHA;
      parsed.data.mediaType = "IMAGE";
      parsed.data.mediaUrl = fig.dataUrl;
      parsed.data.fileName = undefined;
    }

    // mídia (áudio/foto/vídeo/arquivo) sai em SEGUNDO PLANO: a resposta volta
    // na hora (bolha ⏱️) e o sync confirma o ✓ — segurar a resposta até o fim
    // da conversão era o que mostrava erro com o áudio já entregue
    const ehMidia =
      parsed.data.kind !== "NOTE" &&
      parsed.data.mediaType !== "TEXT" &&
      parsed.data.mediaType !== "TEMPLATE";

    const message = await sendMessage({
      conversationId: id,
      companyId: user.companyId,
      body: parsed.data.body,
      kind: parsed.data.kind,
      mediaType: parsed.data.mediaType,
      mediaUrl: parsed.data.mediaUrl,
      fileName: parsed.data.fileName,
      replyToId: parsed.data.replyToId,
      authorId: user.id,
      authorName: user.name,
      background: ehMidia,
    });

    // CONTATO FEITO: mensagem real para a cliente (nota interna não conta)
    // conclui as tarefas de contato dela e tira a sugestão das listas
    if (parsed.data.kind !== "NOTE") {
      const conv = await db.conversation.findUnique({
        where: { id },
        select: { customerId: true },
      });
      if (conv) {
        await concluirTarefasDeContato(user.companyId, conv.customerId).catch(() => 0);
      }
    }

    // mídia volta como LINK (não base64) — mesmo formato do sync da inbox
    return NextResponse.json(
      {
        ...message,
        mediaUrl:
          message.mediaUrl && message.mediaUrl.startsWith("data:")
            ? `/api/messages/${message.id}/media`
            : message.mediaUrl,
      },
      { status: 201 }
    );
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    if (e instanceof Error && e.message === "Conversa não encontrada")
      return NextResponse.json({ error: e.message }, { status: 404 });
    throw e;
  }
}
