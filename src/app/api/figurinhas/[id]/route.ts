import { NextResponse } from "next/server";
import { requireUser, AuthError } from "@/lib/auth";
import { db } from "@/lib/db";
import { isManagerUp } from "@/lib/scope";

/**
 * Apagar figurinha da coleção (RN-119): quem SALVOU ou a gerência. As
 * mensagens já enviadas com ela não mudam (cada uma guarda a própria cópia).
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const fig = await db.figurinha.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, criadaPorId: true },
    });
    if (!fig) return NextResponse.json({ error: "Figurinha não encontrada" }, { status: 404 });
    if (fig.criadaPorId !== user.id && !isManagerUp(user))
      return NextResponse.json(
        { error: "Só quem salvou a figurinha ou a gerência pode apagá-la." },
        { status: 403 }
      );
    await db.figurinha.deleteMany({ where: { id, companyId: user.companyId } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
