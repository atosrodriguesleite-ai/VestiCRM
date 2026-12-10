import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError } from "@/lib/auth";
import { porteiraEtiquetas } from "@/lib/etiquetas/gate";
import { registrarNaMao } from "@/lib/etiquetas/separacao";

const schema = z.object({
  variantId: z.string().min(1).max(60),
  /** true = fecha o que falta da linha como conferido na mão; false = desmarca */
  marcar: z.boolean().optional(),
  /** o − e o + da linha: QUANTAS foram conferidas na mão (o servidor corta no que sobra da linha) */
  quantidade: z.number().int().min(0).max(100000).optional(),
  /** o `separadoEm` que a tela carregou (null = nunca separado): mudou, outra tela concluiu */
  carimbo: z.string().max(40).nullable().optional(),
});

/**
 * CONFERIR NA MÃO, sem leitor (RN-060): o clique na linha. A tela diz QUAL
 * linha e se marca ou desmarca; e o servidor decide sobre o que está gravado (o número do − e + é
 * cortado no que sobra da linha), com a trava por pedido do bipe.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const porta = await porteiraEtiquetas();
    if (!porta.ok) return porta.resposta;
    const { orderId } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    const alvo = parsed.data.quantidade ?? parsed.data.marcar;
    if (alvo === undefined) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    const r = await registrarNaMao(porta.user, orderId, parsed.data.variantId, alvo, parsed.data.carimbo);
    if ("erro" in r) return NextResponse.json({ error: r.erro, motivo: r.motivo ?? null }, { status: 409 });
    return NextResponse.json(r);
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
