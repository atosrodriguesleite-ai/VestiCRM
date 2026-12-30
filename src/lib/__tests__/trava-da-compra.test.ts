import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Banco de mentira que APLICA a condição do updateMany — a trava só vale se a
// condição estiver escrita certa.
const banco = vi.hoisted(() => ({
  pedidos: new Map<string, { companyId: string; etiquetaCompraEm: Date | null }>(),
  falha: false,
}));

type Onde = {
  id: string;
  companyId?: string;
  OR?: Array<{ etiquetaCompraEm: null | { lt: Date } }>;
};

vi.mock("@/lib/db", () => ({
  db: {
    order: {
      updateMany: async ({ where, data }: { where: Onde; data: { etiquetaCompraEm: Date | null } }) => {
        if (banco.falha) throw new Error("banco fora");
        const p = banco.pedidos.get(where.id);
        if (!p) return { count: 0 };
        if (where.companyId && where.companyId !== p.companyId) return { count: 0 };
        if (where.OR) {
          const passa = where.OR.some((c) =>
            c.etiquetaCompraEm === null
              ? p.etiquetaCompraEm === null
              : p.etiquetaCompraEm !== null && p.etiquetaCompraEm < c.etiquetaCompraEm.lt
          );
          if (!passa) return { count: 0 };
        }
        p.etiquetaCompraEm = data.etiquetaCompraEm;
        return { count: 1 };
      },
    },
  },
}));

import { tomarTravaDaCompra, soltarTravaDaCompra, MS_DA_TRAVA } from "../envios/trava-da-compra";

// A trava da compra da etiqueta (texto da RN-016 no CLAUDE.md; o guardião da
// regra é etiqueta-com-nfe.test.ts)

describe("trava da compra da etiqueta", () => {
  beforeEach(() => {
    banco.pedidos.clear();
    banco.falha = false;
    banco.pedidos.set("p1", { companyId: "loja", etiquetaCompraEm: null });
  });

  it("a primeira compra toma a trava; a segunda, ao mesmo tempo, não", async () => {
    expect(await tomarTravaDaCompra("p1", "loja")).toBe(true);
    expect(await tomarTravaDaCompra("p1", "loja")).toBe(false);
  });

  it("solta, a próxima compra passa", async () => {
    await tomarTravaDaCompra("p1", "loja");
    await soltarTravaDaCompra("p1");
    expect(await tomarTravaDaCompra("p1", "loja")).toBe(true);
  });

  it("trava esquecida (função cortada) vence sozinha", async () => {
    const t0 = new Date("2026-12-30T12:00:00Z");
    expect(await tomarTravaDaCompra("p1", "loja", t0)).toBe(true);
    const quase = new Date(t0.getTime() + MS_DA_TRAVA - 1000);
    expect(await tomarTravaDaCompra("p1", "loja", quase)).toBe(false);
    const depois = new Date(t0.getTime() + MS_DA_TRAVA + 1000);
    expect(await tomarTravaDaCompra("p1", "loja", depois)).toBe(true);
  });

  it("pedido de outra loja não é travado (RN-013)", async () => {
    expect(await tomarTravaDaCompra("p1", "vizinha")).toBe(false);
    expect(banco.pedidos.get("p1")!.etiquetaCompraEm).toBeNull();
  });

  it("soltar nunca lança", async () => {
    banco.falha = true;
    await expect(soltarTravaDaCompra("p1")).resolves.toBeUndefined();
  });

  it("a trava dura MAIS que o teto da rota, e a rota a toma antes de comprar e a solta no fim", () => {
    const rota = readFileSync(
      join(process.cwd(), "src/app/api/orders/[id]/frete/route.ts"),
      "utf8"
    );
    const teto = Number(/export const maxDuration = (\d+)/.exec(rota)?.[1]);
    expect(teto).toBeGreaterThan(0);
    expect(MS_DA_TRAVA).toBeGreaterThan(teto * 1000);
    const tomar = rota.indexOf("tomarTravaDaCompra(order.id");
    const comprar = rota.indexOf("await meBuyShipment(");
    const soltar = rota.indexOf("soltarTravaDaCompra(order.id)");
    expect(tomar).toBeGreaterThan(0);
    expect(tomar).toBeLessThan(comprar);
    expect(soltar).toBeGreaterThan(comprar);
    // com a trava na mão, a etiqueta é RELIDA antes de comprar
    const reler = rota.indexOf("db.shipping.findUnique", tomar);
    expect(reler).toBeGreaterThan(tomar);
    expect(reler).toBeLessThan(comprar);
  });
});
