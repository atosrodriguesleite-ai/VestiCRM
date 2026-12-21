import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, AuthError } from "@/lib/auth";
import { isManagerUp } from "@/lib/scope";
import { criarEmOutrasCores } from "@/lib/outras-cores";
import { TETO_DE_CORES } from "@/lib/outras-cores-regra";

// RN-121: cria o modelo em outras cores (um produto por cor), em lote
const schema = z.object({
  ativo: z.boolean().default(true),
  cores: z
    .array(
      z.object({
        cor: z.string().trim().min(1).max(80),
        nome: z.string().max(200).optional(),
        codigo: z.string().max(200).optional(),
        sigla: z.string().max(40).optional(),
      })
    )
    .min(1)
    .max(TETO_DE_CORES),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }
    const r = await criarEmOutrasCores(
      { id: user.id, name: user.name, companyId: user.companyId, gerencia: isManagerUp(user) },
      id,
      parsed.data.cores,
      { ativo: parsed.data.ativo }
    );
    if (!r.ok) return NextResponse.json({ error: r.erro, recusas: r.recusas ?? [] }, { status: r.status });
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
