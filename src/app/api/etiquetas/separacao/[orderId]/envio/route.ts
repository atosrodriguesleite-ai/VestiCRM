import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError } from "@/lib/auth";
import { porteiraEtiquetas } from "@/lib/etiquetas/gate";
import { gravarPlanoDeEnvio } from "@/lib/etiquetas/expedicao";

const schema = z
  .object({
    /** dia "AAAA-MM-DD"; null tira a previsão; ausente não mexe */
    previsao: z.string().max(10).nullable().optional(),
    /** texto livre; null tira; ausente não mexe */
    transportadora: z.string().max(200).nullable().optional(),
  })
  .refine((d) => d.previsao !== undefined || d.transportadora !== undefined);

/**
 * O PLANO DE ENVIO do pedido (RN-115): previsão de envio e transportadora,
 * decididos pela expedição na tela de Separação. Toda a equipe com o módulo
 * (a porteira de sempre da Separação); a regra mora em `gravarPlanoDeEnvio`.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const porta = await porteiraEtiquetas();
    if (!porta.ok) return porta.resposta;
    const { orderId } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    const r = await gravarPlanoDeEnvio(porta.user, orderId, parsed.data);
    if ("erro" in r) return NextResponse.json({ error: r.erro }, { status: r.status });
    return NextResponse.json(r);
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
