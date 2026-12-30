import { NextRequest, NextResponse } from "next/server";
import { requireProducao, producaoErro } from "@/lib/producao-auth";
import { desfazerNota } from "@/lib/producao/nota-de-tecido";

/** Desfaz o lançamento de uma nota de tecido (RN-122) — só sem corte nos rolos dela. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireProducao();
    const { id } = await params;
    const r = await desfazerNota({ id: user.id, name: user.name, companyId: user.companyId }, id);
    if (!r.ok) return NextResponse.json({ error: r.frase }, { status: r.status });
    return NextResponse.json(r);
  } catch (e) {
    return producaoErro(e);
  }
}
