import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProducao, producaoErro } from "@/lib/producao-auth";
import { juntarTecidos } from "@/lib/producao/juntar-tecidos";

/** Juntar vários tecidos num só (RN-123) — os rolos vão juntos, nada se perde. */
const schema = z.object({
  ficaId: z.string().min(1),
  outrosIds: z.array(z.string().min(1)).min(1).max(60),
  nome: z.string().min(1).max(80),
});

export async function POST(req: NextRequest) {
  try {
    const user = await requireProducao();
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Escolha os tecidos e diga o nome." }, { status: 400 });
    }
    const r = await juntarTecidos(
      { id: user.id, name: user.name, companyId: user.companyId },
      parsed.data
    );
    if (!r.ok) return NextResponse.json({ error: r.frase }, { status: r.status });
    return NextResponse.json(r);
  } catch (e) {
    return producaoErro(e);
  }
}
