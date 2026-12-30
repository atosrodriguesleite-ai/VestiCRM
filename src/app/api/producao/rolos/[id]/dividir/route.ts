import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProducao, producaoErro } from "@/lib/producao-auth";
import { dividirRolo } from "@/lib/producao/dividir-rolo";

/** Dividir um rolo em N rolos iguais (RN-124) — só o que nunca entrou em corte. */
const schema = z.object({ partes: z.number().int().min(2).max(1000) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireProducao();
    const { id } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Diga em quantos rolos dividir." }, { status: 400 });
    }
    const r = await dividirRolo(user.companyId, id, parsed.data.partes);
    if (!r.ok) return NextResponse.json({ error: r.frase }, { status: r.status });
    return NextResponse.json(r);
  } catch (e) {
    return producaoErro(e);
  }
}
