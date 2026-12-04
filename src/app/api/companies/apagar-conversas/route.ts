import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, AuthError } from "@/lib/auth";
import { FONTE_AUDITORIA } from "@/lib/gestao";
import {
  apagarEtapaDeConversas,
  contarConversasDaLoja,
  corteSeguro,
} from "@/lib/comm/apagar-conversas";

/**
 * APAGAR AS CONVERSAS DE UMA LOJA (RN-114) — só o Super Admin, pela Gestão.
 *
 * Apaga conversas e mensagens; clientes, pedidos e o resto ficam. Não tem
 * desfazer, então a porta é a da exclusão de loja: só o Super Admin, com o
 * nome da loja DIGITADO, e o que foi apagado fica registrado (quem, quando,
 * quantas) — depois não há como conferir no banco.
 *
 * Em ETAPAS: o GET da confirmação devolve a contagem E o instante do corte;
 * a tela manda esse MESMO corte em toda etapa, até `restam` chegar a zero. O
 * corte nasce no GET, e não na primeira etapa, de propósito (achado da
 * revisão): a primeira etapa que morresse sem resposta deixava a tela sem
 * corte, e a retomada fixava outro, mais tarde — apagando a conversa que
 * nasceu no intervalo.
 */
export const maxDuration = 60;

async function superAdmin() {
  const user = await requireUser();
  return user.role === "SUPERADMIN" ? user : null;
}

/** Quantas conversas e mensagens a loja tem — o número que a confirmação mostra. */
export async function GET(req: NextRequest) {
  try {
    const user = await superAdmin();
    if (!user) return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
    const companyId = req.nextUrl.searchParams.get("companyId") ?? "";
    const company = companyId
      ? await db.company.findUnique({ where: { id: companyId }, select: { id: true } })
      : null;
    if (!company) return NextResponse.json({ error: "Loja não encontrada" }, { status: 404 });
    const corte = new Date();
    const [contagem, conexao] = await Promise.all([
      contarConversasDaLoja(company.id, corte),
      db.commSettings.findUnique({
        where: { companyId: company.id },
        select: { evolutionStatus: true },
      }),
    ]);
    return NextResponse.json(
      {
        ...contagem,
        corte: corte.toISOString(),
        // loja CONECTADA: a janela avisa — mensagem pode chegar no meio, e o
        // alarme de "WhatsApp mudo" (RN-105) recomeça do zero
        conectada: conexao?.evolutionStatus === "CONECTADO",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}

const schema = z.object({
  companyId: z.string().min(1),
  confirmacao: z.string().min(1), // o nome da loja, digitado
  corte: z.string().min(1).max(40), // o instante devolvido pelo GET da confirmação
  inicio: z.boolean().optional(), // primeira etapa: grava a auditoria
});

export async function POST(req: NextRequest) {
  try {
    const user = await superAdmin();
    if (!user) return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }
    const company = await db.company.findUnique({
      where: { id: parsed.data.companyId },
      select: { id: true, name: true, slug: true },
    });
    if (!company) return NextResponse.json({ error: "Loja não encontrada" }, { status: 404 });

    // o nome é conferido em TODA etapa, não só na primeira: cada chamada apaga
    const digitado = parsed.data.confirmacao.trim().toLocaleLowerCase("pt-BR");
    if (digitado !== company.name.trim().toLocaleLowerCase("pt-BR")) {
      return NextResponse.json(
        { error: `Para apagar, digite exatamente o nome da loja: ${company.name}` },
        { status: 409 }
      );
    }

    // corte ilegível é RECUSADO: tratá-lo como "agora" apagaria mais do que
    // a confirmação mostrou
    if (Number.isNaN(new Date(parsed.data.corte).getTime())) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }
    const corte = corteSeguro(parsed.data.corte);

    if (parsed.data.inicio) {
      // registra ANTES de apagar: depois não existe mais de onde tirar isso.
      // E SEM REGISTRO NÃO APAGA (achado da revisão): engolir a falha aqui
      // deixaria um ato sem volta sem dizer quem fez nem quantas eram.
      const antes = await contarConversasDaLoja(company.id, corte);
      try {
        await db.errorLog.create({
          data: {
            source: FONTE_AUDITORIA,
            path: "/gestao",
            message: `Conversas APAGADAS: ${company.name} (${company.slug}) por ${user.name}`,
            detail: JSON.stringify({ ...antes, corte: corte.toISOString() }),
          },
        });
      } catch {
        return NextResponse.json(
          { error: "Não foi possível registrar a limpeza, então nada foi apagado. Tente de novo." },
          { status: 500 }
        );
      }
    }

    const etapa = await apagarEtapaDeConversas(company.id, corte);

    // a Central de Comunicação da LOJA também diz o que houve — é onde a
    // gerência dela olha quando pergunta "cadê as conversas?"
    await db.commEvent
      .create({
        data: {
          companyId: company.id,
          channel: "WHATSAPP",
          direction: "OUT",
          type: "conversas.apagadas",
          status: "OK",
          payload: JSON.stringify({
            por: `${user.name} (plataforma)`,
            apagadas: etapa.apagadas,
            restam: etapa.restam,
            poupadas: etapa.poupadas,
            corte: corte.toISOString(),
          }),
        },
      })
      .catch(() => {});

    return NextResponse.json({ ok: true, ...etapa, corte: corte.toISOString() });
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
