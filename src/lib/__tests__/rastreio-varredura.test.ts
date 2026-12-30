import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * A VARREDURA DE RASTREIO NÃO DEIXA O "POSTADO" ESPERANDO (30/12/2026).
 * Relato do dono: pacote postado ontem e o pedido ainda em "Separação". A
 * varredura perguntava um envio por chamada (120/h para a plataforma
 * inteira) e só revia cada um de 3 em 3 horas. Aqui fica preso: os envios da
 * mesma loja vão JUNTOS numa chamada, loja nunca se mistura, a etiqueta ainda
 * não postada é revista em 40 min, e a chamada em lista que falha cai no um
 * a um de sempre (nunca cala a fila).
 */
const estado = vi.hoisted(() => ({
  envios: [] as Array<Record<string, unknown>>,
  where: null as unknown,
  take: 0,
  lote: [] as Array<{ companyId: string; ids: string[] }>,
  um: [] as string[],
  loteFalha: false,
  respostas: {} as Record<string, { status: string } | undefined>,
  marcados: [] as string[],
  aplicados: [] as Array<{ companyId: string; id: string; status: string | null }>,
}));

vi.mock("@/lib/db", () => {
  const db = {
    systemHealth: {
      createMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 1 }),
    },
    shipping: {
      findMany: async (args: { where: unknown; take?: number }) => {
        // a varredura é a consulta com `take`; o aviso de atraso vem depois
        if (!estado.where) {
          estado.where = args.where;
          estado.take = args.take ?? 0;
          return estado.envios;
        }
        return [];
      },
      update: async (args: { where: { id: string }; data: { meStatus?: string } }) => {
        if (args.data.meStatus === undefined) estado.marcados.push(args.where.id);
        return { id: args.where.id };
      },
    },
    order: {
      // sem pedido, o `aplicarRastreio` devolve o envio como está — aqui só
      // interessa QUEM chegou até ele, e com qual resposta
      findFirst: async (args: { where: { id: string; companyId: string } }) => {
        estado.aplicados.push({ companyId: args.where.companyId, id: args.where.id, status: null });
        return null;
      },
    },
    user: { findMany: async () => [] },
  };
  return { db };
});

vi.mock("@/lib/melhorenvio", () => ({
  meTrackingLote: async (companyId: string, ids: string[]) => {
    estado.lote.push({ companyId, ids });
    if (estado.loteFalha) return null;
    const mapa = new Map();
    for (const id of ids) {
      const r = estado.respostas[id];
      if (r) mapa.set(id, { tracking: null, status: r.status, postedAt: null, deliveredAt: null });
    }
    return mapa;
  },
  meTracking: async (_companyId: string, id: string) => {
    estado.um.push(id);
    const r = estado.respostas[id];
    return r ? { tracking: null, status: r.status, postedAt: null, deliveredAt: null } : null;
  },
}));
vi.mock("@/lib/push", () => ({ sendToUser: async () => {} }));

import {
  atualizarRastreiosSeDevido,
  chamadasPorLoja,
  ondeRevisitar,
  POR_CHAMADA,
} from "../rastreio";

const envio = (n: number, companyId: string) => ({
  id: `s${n}`,
  orderId: `o${n}`,
  meOrderId: `me${n}`,
  meStatus: "ETIQUETA",
  trackingCode: null,
  shippedAt: null,
  deliveredAt: null,
  publicCode: null,
  prazoDias: null,
  previstoAte: null,
  order: { companyId },
});

beforeEach(() => {
  estado.envios = [];
  estado.where = null;
  estado.take = 0;
  estado.lote = [];
  estado.um = [];
  estado.loteFalha = false;
  estado.respostas = {};
  estado.marcados = [];
  estado.aplicados = [];
});

describe("chamadasPorLoja", () => {
  it("junta a mesma loja, nunca mistura duas, e respeita o teto por chamada", () => {
    const fila = [
      envio(1, "A"),
      envio(2, "B"),
      envio(3, "A"),
      envio(4, "A"),
      envio(5, "B"),
    ];
    const c = chamadasPorLoja(fila, 2);
    expect(c.map((x) => [x.companyId, x.envios.map((e) => e.id)])).toEqual([
      ["A", ["s1", "s3"]],
      ["B", ["s2", "s5"]],
      ["A", ["s4"]],
    ]);
  });
  it("fila vazia não vira chamada", () => {
    expect(chamadasPorLoja([])).toEqual([]);
  });
});

describe("ondeRevisitar", () => {
  it("antes de postar revê em 40 min; o resto em 3 h; nunca consultado entra sempre", () => {
    const agora = new Date("2026-12-30T12:00:00Z");
    const { OR } = ondeRevisitar(agora);
    expect(OR[0]).toEqual({ trackedAt: null });
    expect(OR[1]).toEqual({
      meStatus: { in: ["COMPRADO", "GERANDO", "ETIQUETA"] },
      trackedAt: { lt: new Date("2026-12-30T11:20:00Z") },
    });
    expect(OR[2]).toEqual({ trackedAt: { lt: new Date("2026-12-30T09:00:00Z") } });
  });
});

describe("a rodada da varredura", () => {
  it("pergunta em LISTA por loja e usa a régua de revisita na consulta", async () => {
    estado.envios = [
      ...Array.from({ length: POR_CHAMADA + 1 }, (_, i) => envio(i + 1, "A")),
      envio(100, "B"),
    ];
    for (const e of estado.envios) estado.respostas[e.meOrderId as string] = { status: "posted" };
    await atualizarRastreiosSeDevido();

    expect(estado.take).toBe(200);
    expect(JSON.stringify(estado.where)).toContain('"COMPRADO","GERANDO","ETIQUETA"');
    // 21 envios da loja A = 2 chamadas; a loja B tem a dela; nenhuma um a um
    expect(estado.lote.map((l) => [l.companyId, l.ids.length])).toEqual([
      ["A", POR_CHAMADA],
      ["A", 1],
      ["B", 1],
    ]);
    expect(estado.um).toEqual([]);
    // todo envio respondido chegou ao aplicarRastreio, com a loja DELE
    expect(estado.aplicados).toHaveLength(POR_CHAMADA + 2);
    expect(estado.aplicados.find((a) => a.id === "o100")?.companyId).toBe("B");
    expect(estado.marcados).toEqual([]);
  });

  it("id que não veio na resposta só marca a tentativa (não trava a fila)", async () => {
    estado.envios = [envio(1, "A"), envio(2, "A")];
    estado.respostas.me1 = { status: "posted" };
    await atualizarRastreiosSeDevido();
    expect(estado.aplicados.map((a) => a.id)).toEqual(["o1"]);
    expect(estado.marcados).toEqual(["s2"]);
  });

  it("a chamada em lista que FALHA cai no um a um — a fila nunca fica muda", async () => {
    estado.loteFalha = true;
    estado.envios = [envio(1, "A"), envio(2, "A"), envio(3, "A")];
    estado.respostas.me1 = { status: "posted" };
    estado.respostas.me3 = { status: "posted" };
    await atualizarRastreiosSeDevido();
    expect(estado.um).toEqual(["me1", "me2", "me3"]);
    expect(estado.aplicados.map((a) => a.id)).toEqual(["o1", "o3"]);
    expect(estado.marcados).toEqual(["s2"]);
  });
});
