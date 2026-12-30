import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProducao, producaoErro } from "@/lib/producao-auth";
import { lancarNota, previaDaNota } from "@/lib/producao/nota-de-tecido";

/**
 * NOTA FISCAL DE TECIDO → ESTOQUE DE TECIDOS (RN-122). Dois passos pela mesma
 * porta: `ler` devolve a prévia (não grava nada) e `lancar` relê o MESMO XML
 * e grava — quilos e valores saem sempre do arquivo, nunca da tela.
 */
const linha = z.object({
  n: z.number().int().positive(),
  fabricId: z.string().min(1).max(60).nullable().optional(),
  novo: z
    .object({
      name: z.string().max(80),
      widthM: z.number(),
      yieldMPerKg: z.number(),
      grammage: z.number().nullable().optional(),
      composition: z.string().max(200).nullable().optional(),
    })
    .nullable()
    .optional(),
  color: z.string().max(60),
  kg: z.number().nullable().optional(),
  // quantos rolos físicos vieram na linha (RN-124); o servidor corta no teto
  rolos: z.number().int().positive().max(1000).nullable().optional(),
});
const schema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("ler"), xml: z.string().min(1).max(4_000_000) }),
  z.object({
    acao: z.literal("lancar"),
    xml: z.string().min(1).max(4_000_000),
    itens: z.array(linha).min(1).max(200),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    const user = await requireProducao();
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json(
        { error: "Não consegui ler o arquivo enviado. Use o XML da nota fiscal." },
        { status: 400 }
      );
    const d = parsed.data;
    if (d.acao === "ler") {
      const r = await previaDaNota(user.companyId, d.xml);
      if (!r.ok) return NextResponse.json({ error: r.frase }, { status: r.status });
      return NextResponse.json(r.previa);
    }
    const r = await lancarNota(
      { id: user.id, name: user.name, companyId: user.companyId },
      d.xml,
      d.itens
    );
    if (!r.ok) return NextResponse.json({ error: r.frase }, { status: r.status });
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    return producaoErro(e);
  }
}
