// Guarda RN-114
/**
 * APAGAR AS CONVERSAS DE UMA LOJA — a porta e a régua do corte.
 *
 * A cascata do banco e o recorte por loja são provados contra o Postgres de
 * verdade (`scripts/e2e-apagar-conversas.ts`). Aqui fica o que é da PORTA:
 * quem pode, o nome digitado em toda etapa, o corte que nunca vai para o
 * futuro, o registro antes de apagar e o `companyId` em todo comando.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const estado = vi.hoisted(() => ({
  papel: "SUPERADMIN" as string,
  loja: { id: "lojaA", name: "Entre Linhas", slug: "entre-linhas" } as
    | { id: string; name: string; slug: string }
    | null,
  conversas: [] as {
    id: string;
    companyId: string;
    createdAt: Date;
    lastMessageAt: Date;
    lastInboundAt: Date | null;
    lastOutboundAt: Date | null;
  }[],
  avisos: [] as { companyId: string; convId: string | null }[],
  auditoriaFalha: false,
  auditorias: [] as { message: string; detail: string }[],
  eventos: [] as { companyId: string; type: string; payload: string }[],
  deletes: [] as { companyId?: string }[],
}));

vi.mock("@/lib/auth", () => {
  class AuthError extends Error {}
  return {
    AuthError,
    requireUser: async () => ({ id: "u1", companyId: "plataforma", role: estado.papel, name: "Atos" }),
  };
});

// O banco de mentira ENTENDE a régua (data, nulo, AND/OR): um `where` que
// perdesse o filtro de atividade apagaria a conversa errada aqui também.
type Campo = Date | string | null;
type Onde = Record<string, unknown>;
type Conv = (typeof estado.conversas)[number];
function casa(c: Conv, w: Onde): boolean {
  return Object.entries(w).every(([chave, regra]) => {
    if (chave === "AND") return (regra as Onde[]).every((r) => casa(c, r));
    if (chave === "OR") return (regra as Onde[]).some((r) => casa(c, r));
    const valor = (c as unknown as Record<string, Campo>)[chave];
    if (regra === null) return valor === null;
    if (typeof regra === "string") return valor === regra;
    const r = regra as { lte?: Date; in?: string[] };
    if (r.in) return r.in.includes(valor as string);
    if (r.lte) return valor instanceof Date && valor.getTime() <= r.lte.getTime();
    throw new Error(`regra que o banco de mentira não conhece: ${chave}`);
  });
}

vi.mock("@/lib/db", () => ({
  db: {
    company: { findUnique: vi.fn(async () => estado.loja) },
    conversation: {
      count: vi.fn(async ({ where }: { where: Onde }) => estado.conversas.filter((c) => casa(c, where)).length),
      findMany: vi.fn(async ({ where, take }: { where: Onde; take: number }) =>
        estado.conversas.filter((c) => casa(c, where)).slice(0, take).map((c) => ({ id: c.id })),
      ),
      deleteMany: vi.fn(async ({ where }: { where: Onde }) => {
        estado.deletes.push({ companyId: where.companyId as string | undefined });
        const antes = estado.conversas.length;
        estado.conversas = estado.conversas.filter((c) => !casa(c, where));
        return { count: antes - estado.conversas.length };
      }),
    },
    message: { count: vi.fn(async () => 7) },
    commSettings: { findUnique: vi.fn(async () => ({ evolutionStatus: "CONECTADO" })) },
    notification: {
      updateMany: vi.fn(async ({ where }: { where: { companyId: string; convId: { in: string[] } } }) => {
        for (const a of estado.avisos)
          if (a.companyId === where.companyId && a.convId && where.convId.in.includes(a.convId)) a.convId = null;
        return { count: 0 };
      }),
    },
    errorLog: {
      create: vi.fn(async ({ data }: { data: { message: string; detail: string } }) => {
        if (estado.auditoriaFalha) throw new Error("banco fora");
        estado.auditorias.push(data);
        return data;
      }),
    },
    commEvent: {
      create: vi.fn(async ({ data }: { data: { companyId: string; type: string; payload: string } }) => {
        estado.eventos.push(data);
        return data;
      }),
    },
  },
}));

import { GET, POST } from "@/app/api/companies/apagar-conversas/route";
import { apagarEtapaDeConversas, corteSeguro } from "@/lib/comm/apagar-conversas";

const pedir = (corpo: unknown) =>
  POST(
    new NextRequest("http://x/api/companies/apagar-conversas", {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
  );

const ontem = new Date(Date.now() - 86_400_000);
const conv = (id: string, companyId: string, extra: Partial<Conv> = {}): Conv => ({
  id,
  companyId,
  createdAt: ontem,
  lastMessageAt: ontem,
  lastInboundAt: null,
  lastOutboundAt: null,
  ...extra,
});
/** o corte que o GET da confirmação devolveria agora */
const corteDeAgora = () => new Date().toISOString();

beforeEach(() => {
  estado.papel = "SUPERADMIN";
  estado.loja = { id: "lojaA", name: "Entre Linhas", slug: "entre-linhas" };
  estado.conversas = [conv("a1", "lojaA"), conv("a2", "lojaA", { lastInboundAt: ontem }), conv("b1", "lojaB")];
  estado.avisos = [];
  estado.auditoriaFalha = false;
  estado.auditorias = [];
  estado.eventos = [];
  estado.deletes = [];
});

describe("corte da limpeza", () => {
  const agora = new Date("2026-12-04T15:00:00Z");
  it("ausente ou torto vale agora", () => {
    expect(corteSeguro(undefined, agora)).toEqual(agora);
    expect(corteSeguro("não é data", agora)).toEqual(agora);
  });
  it("no passado é respeitado — é o instante em que a limpeza começou", () => {
    expect(corteSeguro("2026-12-04T14:59:00Z", agora).toISOString()).toBe("2026-12-04T14:59:00.000Z");
  });
  it("no futuro é puxado para agora: não apaga a conversa que ainda vai nascer", () => {
    expect(corteSeguro("2030-01-01T00:00:00Z", agora)).toEqual(agora);
  });
});

describe("porta de apagar conversas", () => {
  it("só o Super Admin — o admin da loja leva 403 e nada é apagado", async () => {
    for (const papel of ["ADMIN", "MANAGER", "SELLER", "SUPPORT"]) {
      estado.papel = papel;
      const r = await pedir({ companyId: "lojaA", confirmacao: "Entre Linhas", corte: corteDeAgora(), inicio: true });
      expect(r.status).toBe(403);
      const g = await GET(new NextRequest("http://x/api/companies/apagar-conversas?companyId=lojaA"));
      expect(g.status).toBe(403);
    }
    expect(estado.conversas).toHaveLength(3);
    expect(estado.deletes).toHaveLength(0);
  });

  it("nome digitado errado recusa em TODA etapa, sem apagar e sem registrar", async () => {
    for (const inicio of [true, false]) {
      const r = await pedir({ companyId: "lojaA", confirmacao: "Entre Linha", corte: corteDeAgora(), inicio });
      expect(r.status).toBe(409);
    }
    expect(estado.conversas).toHaveLength(3);
    expect(estado.auditorias).toHaveLength(0);
  });

  it("sem corte, ou com corte ilegível, é 400 — nunca vira 'agora'", async () => {
    expect((await pedir({ companyId: "lojaA", confirmacao: "Entre Linhas" })).status).toBe(400);
    expect((await pedir({ companyId: "lojaA", confirmacao: "Entre Linhas", corte: "ontem" })).status).toBe(400);
    expect(estado.conversas).toHaveLength(3);
  });

  it("loja que não existe é 404", async () => {
    estado.loja = null;
    expect((await pedir({ companyId: "x", confirmacao: "x", corte: corteDeAgora() })).status).toBe(404);
  });

  it("apaga só a loja pedida, registra antes e diz o que restou", async () => {
    const r = await pedir({ companyId: "lojaA", confirmacao: "  entre linhas ", corte: corteDeAgora(), inicio: true });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, apagadas: 2, restam: 0, poupadas: 0 });
    // a vizinha fica, e o comando que apaga leva o companyId
    expect(estado.conversas.map((c) => c.id)).toEqual(["b1"]);
    expect(estado.deletes.length).toBeGreaterThan(0);
    expect(estado.deletes.every((x) => x.companyId === "lojaA")).toBe(true);
    // auditoria da plataforma com quem e quantas; e a Central da loja
    expect(estado.auditorias).toHaveLength(1);
    expect(estado.auditorias[0].message).toContain("Entre Linhas");
    expect(estado.auditorias[0].message).toContain("Atos");
    expect(JSON.parse(estado.auditorias[0].detail)).toMatchObject({ conversas: 2 });
    expect(estado.eventos).toHaveLength(1);
    expect(estado.eventos[0]).toMatchObject({ companyId: "lojaA", type: "conversas.apagadas" });
  });

  it("sem conseguir registrar, NÃO apaga", async () => {
    estado.auditoriaFalha = true;
    const r = await pedir({ companyId: "lojaA", confirmacao: "Entre Linhas", corte: corteDeAgora(), inicio: true });
    expect(r.status).toBe(500);
    expect(estado.conversas).toHaveLength(3);
    expect(estado.deletes).toHaveLength(0);
  });

  it("etapa seguinte não repete a auditoria e poupa a conversa nascida depois do corte", async () => {
    const corte = new Date(Date.now() - 1000).toISOString();
    estado.conversas.push(conv("a-nova", "lojaA", { createdAt: new Date(), lastMessageAt: new Date() }));
    const r = await pedir({ companyId: "lojaA", confirmacao: "Entre Linhas", corte });
    expect(await r.json()).toMatchObject({ restam: 0, poupadas: 0 });
    expect(estado.conversas.map((c) => c.id).sort()).toEqual(["a-nova", "b1"]);
    expect(estado.auditorias).toHaveLength(0);
  });

  it("a confirmação traz a contagem da loja pedida, o corte e se está conectada", async () => {
    const g = await GET(new NextRequest("http://x/api/companies/apagar-conversas?companyId=lojaA"));
    const d = await g.json();
    expect(d).toMatchObject({ conversas: 2, mensagens: 7, conectada: true });
    expect(Number.isNaN(new Date(d.corte).getTime())).toBe(false);
  });
});

describe("a régua do que é apagado", () => {
  const corte = new Date(Date.now() - 60_000);
  const depois = new Date();

  it("conversa ANTIGA com mensagem depois do corte fica — chegou, saiu ou bolha do catálogo", async () => {
    estado.conversas = [
      conv("parada", "lojaA"),
      conv("cliente-escreveu", "lojaA", { lastInboundAt: depois, lastMessageAt: depois }),
      conv("loja-respondeu", "lojaA", { lastOutboundAt: depois }),
      conv("pedido-do-catalogo", "lojaA", { lastMessageAt: depois }),
    ];
    const r = await apagarEtapaDeConversas("lojaA", corte);
    expect(r).toEqual({ apagadas: 1, restam: 0, poupadas: 3 });
    expect(estado.conversas.map((c) => c.id)).toEqual(["cliente-escreveu", "loja-respondeu", "pedido-do-catalogo"]);
  });

  it("o aviso do sino da conversa apagada perde o vínculo; o da vizinha não", async () => {
    estado.avisos = [
      { companyId: "lojaA", convId: "a1" },
      { companyId: "lojaB", convId: "b1" },
    ];
    await apagarEtapaDeConversas("lojaA", new Date());
    expect(estado.avisos).toEqual([
      { companyId: "lojaA", convId: null },
      { companyId: "lojaB", convId: "b1" },
    ]);
  });

  it("sem tempo nenhum ainda apaga um lote, e diz quantas restam", async () => {
    estado.conversas = ["1", "2", "3", "4", "5"].map((n) => conv(`c${n}`, "lojaA"));
    const r = await apagarEtapaDeConversas("lojaA", new Date(), { orcamentoMs: 0, porLote: 2 });
    expect(r).toEqual({ apagadas: 2, restam: 3, poupadas: 0 });
  });
});
