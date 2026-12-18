import { NextResponse } from "next/server";
import { requireUser, AuthError } from "@/lib/auth";
import { pushConfigured, sendToUser } from "@/lib/push";

/**
 * NOTIFICAÇÃO DE TESTE (RN-120): manda um aviso para os aparelhos de QUEM
 * PEDIU e devolve o que o serviço de push respondeu. É a prova que faltava:
 * "ativadas neste aparelho" não dizia se o aviso de fato chega.
 */
export async function POST() {
  try {
    const user = await requireUser();
    if (!pushConfigured())
      return NextResponse.json({ configurado: false, inscricoes: 0, enviadas: 0, mortas: 0, falhas: 0, motivo: null });
    const r = await sendToUser(user.id, {
      title: "🔔 Teste de notificação",
      body: "Chegou! É assim que o aviso de venda paga aparece neste aparelho.",
      url: "/configuracoes",
      tag: "teste-de-notificacao",
    });
    return NextResponse.json(
      { configurado: true, inscricoes: r.inscricoes, enviadas: r.sent, mortas: r.mortas, falhas: r.falhas, motivo: r.motivo },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
