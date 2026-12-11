import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { db } from "@/lib/db";
import { makeSwatch } from "@/lib/color";
import { porteiraEtiquetas } from "@/lib/etiquetas/gate";
import { producaoParaATv } from "@/lib/etiquetas/separacao";
import { montarProducaoDaTv } from "@/lib/etiquetas/producao-tv-regra";

export const dynamic = "force-dynamic";

/**
 * A PRODUÇÃO NA TV (RN-117): a porta LEVE que a tela da parede pede a cada
 * 20 s — só as peças que falta fazer e o placar. Mesma porteira da
 * Separação (módulo ligado, com login) e o recorte de quem vê (RN-007).
 * Leva o NOME DA CLIENTE de cada pedido (pedido do dono, 11/12/2026: "para
 * facilitar a comunicação") — a primeira versão levava só o número. É tela
 * interna, com login e o recorte de pedidos de quem entrou.
 */
export async function GET() {
  try {
    const porta = await porteiraEtiquetas();
    if (!porta.ok) return porta.resposta;
    const agora = new Date();
    const [{ pedidos, cortada }, loja] = await Promise.all([
      producaoParaATv(porta.user),
      db.company.findUnique({ where: { id: porta.user.companyId }, select: { name: true, catalogColors: { select: { name: true, hex: true } } } }),
    ]);
    const { pecas, fila, placar } = montarProducaoDaTv(pedidos, agora);
    const bolinha = makeSwatch(loja?.catalogColors ?? []);
    return NextResponse.json(
      { loja: loja?.name ?? "", agora: agora.toISOString(), cortada, placar, pecas: pecas.map((p) => ({ ...p, hex: p.cor ? bolinha(p.cor) : null })),
        // a fila que a tela desenha: um bloco por pedido, com as peças dele
        fila: fila.map((g) => ({ ...g, linhas: g.linhas.map((l) => ({ ...l, hex: l.cor ? bolinha(l.cor) : null })) })), },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
