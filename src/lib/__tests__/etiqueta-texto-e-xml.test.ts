import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", () => ({
  db: {
    melhorEnvioConnection: {
      findUnique: async () => ({ accessToken: "tok", expiresAt: null, refreshToken: null }),
    },
  },
}));
vi.mock("@/lib/crypto", () => ({
  encryptSecret: (s: string) => s,
  decryptSecret: (s: string) => s,
}));

import {
  complementoDaEtiqueta,
  observacaoDaEtiqueta,
  recusaPedeXmlDaNota,
  COMPLEMENTO_MAX,
  OBSERVACAO_MAX,
} from "../envios/etiqueta-texto";
import { meBuyShipment, pessoaME, opcoesFiscaisME } from "../melhorenvio";

// Complemento curto, observação e XML da nota (texto da RN-016 no
// CLAUDE.md; o guardião da regra é etiqueta-com-nfe.test.ts)

/**
 * Relato do dono (01/12/2026): (1) a Azul recusou a etiqueta COM a chave da
 * nota pedindo o ARQUIVO XML — e a tela mandava conferir o CNPJ, que não
 * tinha nada a ver; (2) o complemento de 30 letras voltou com "Reduza o
 * número de caracteres", e não havia onde escrever a observação para a
 * transportadora.
 */

const chave = "35240114200166000187550010000000015123456789";

describe("complemento e observação da etiqueta", () => {
  it("complemento curto passa como está", () => {
    expect(complementoDaEtiqueta("Apto 12")).toEqual({ texto: "Apto 12", encurtado: false });
    expect(complementoDaEtiqueta(null)).toEqual({ texto: "", encurtado: false });
  });

  it("o complemento do relato sai com até 20, cortado na palavra", () => {
    const c = complementoDaEtiqueta("Portao de carr, ao lado da 9da");
    expect(c.encurtado).toBe(true);
    expect(c.texto.length).toBeLessThanOrEqual(COMPLEMENTO_MAX);
    expect(c.texto).toBe("Portao de carr, ao");
  });

  it("palavra única enorme é cortada no teto, sem pontuação pendurada", () => {
    const c = complementoDaEtiqueta("Bloco-C-Apartamento-1203-Fundos");
    expect(c.texto.length).toBeLessThanOrEqual(COMPLEMENTO_MAX);
    expect(c.texto).not.toMatch(/[-,]$/);
  });

  it("observação vazia + complemento encurtado = vai o complemento completo", () => {
    expect(observacaoDaEtiqueta(undefined, "Portao de carr, ao lado da 9da")).toBe(
      "Portao de carr, ao lado da 9da"
    );
    expect(observacaoDaEtiqueta(undefined, "Apto 12")).toBe("");
    // apagar a sugestão na tela é decidir não mandar nada
    expect(observacaoDaEtiqueta("", "Portao de carr, ao lado da 9da")).toBe("");
  });

  it("a observação digitada manda, com teto", () => {
    expect(observacaoDaEtiqueta("  tocar  a campainha ", "Portao de carr, ao lado da 9da")).toBe(
      "tocar a campainha"
    );
    expect(observacaoDaEtiqueta("x".repeat(300), null).length).toBe(OBSERVACAO_MAX);
  });

  it("a etiqueta leva o complemento curto", () => {
    const p = pessoaME({
      name: "Susana",
      cpf: "04565718766",
      cnpj: null,
      phone: null,
      email: null,
      zip: "29176000",
      street: "Praca Barbosa Leao",
      number: "350",
      complement: "Portao de carr, ao lado da 9da",
      district: "Sede",
      city: "Serra",
      state: "ES",
    });
    expect(p.complement).toBe("Portao de carr, ao");
  });

  it("reconhece a recusa que pede o XML da nota", () => {
    expect(
      recusaPedeXmlDaNota(
        "Anexar arquivo XML da nota fiscal é obrigatória para esta transportadora em envios comerciais"
      )
    ).toBe(true);
    expect(recusaPedeXmlDaNota("Saldo insuficiente")).toBe(false);
    expect(recusaPedeXmlDaNota("Chave da nota fiscal inválida")).toBe(false);
  });

  it("o XML só entra na nota quando é passado", () => {
    expect(opcoesFiscaisME(chave)).toEqual({ non_commercial: false, invoice: { key: chave } });
    expect(opcoesFiscaisME(chave, "<nfeProc/>")).toEqual({
      non_commercial: false,
      invoice: { key: chave, xml_content: "<nfeProc/>" },
    });
    expect(opcoesFiscaisME(null, "<nfeProc/>")).toEqual({ non_commercial: true });
  });
});

describe("compra da etiqueta: a transportadora que pede o XML", () => {
  const corpos: Array<{ path: string; body: Record<string, unknown> }> = [];
  let respostasDoCarrinho: Array<{ status: number; body: unknown }> = [];

  beforeEach(() => {
    corpos.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        corpos.push({ path, body });
        const json = (status: number, b: unknown) =>
          new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
        if (path.endsWith("/me/cart")) {
          const r = respostasDoCarrinho.shift() ?? { status: 200, body: { id: "c1", price: 30 } };
          return json(r.status, r.body);
        }
        if (path.endsWith("/me/shipment/print")) return json(200, { url: "https://etiqueta" });
        return json(200, {});
      })
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const base = {
    companyId: "loja",
    serviceId: 9,
    from: {
      name: "Loja",
      cpf: null,
      cnpj: "14200166000187",
      phone: null,
      email: null,
      zip: "01000000",
      street: "Rua A",
      number: "1",
      complement: null,
      district: "Centro",
      city: "São Paulo",
      state: "SP",
    },
    to: {
      name: "Susana",
      cpf: "04565718766",
      cnpj: null,
      phone: null,
      email: null,
      zip: "29176000",
      street: "Praca Barbosa Leao",
      number: "350",
      complement: "Portao de carr, ao lado da 9da",
      district: "Sede",
      city: "Serra",
      state: "ES",
    },
    items: [{ name: "Regata", quantity: 2, unitPrice: 30 }],
    weightKg: 1,
    insuranceValue: 60,
    orderLabel: "Pedido #1",
    nfeKey: chave,
  };
  const recusaXml = {
    status: 422,
    body: {
      message:
        "Anexar arquivo XML da nota fiscal é obrigatória para esta transportadora em envios comerciais",
    },
  };

  it("busca o XML no Bling e pede de novo com xml_content", async () => {
    respostasDoCarrinho = [recusaXml, { status: 200, body: { id: "c2", price: 41 } }];
    const buscar = vi.fn(async () => ({ ok: true as const, xml: "<nfeProc>ok</nfeProc>" }));
    const r = await meBuyShipment({ ...base, buscarXmlDaNota: buscar });
    expect(r.ok).toBe(true);
    expect(buscar).toHaveBeenCalledWith(chave);
    const carrinhos = corpos.filter((c) => c.path.endsWith("/me/cart"));
    expect(carrinhos).toHaveLength(2);
    const opc0 = carrinhos[0].body.options as Record<string, unknown>;
    const opc1 = carrinhos[1].body.options as Record<string, unknown>;
    expect(opc0.invoice).toEqual({ key: chave });
    expect(opc1.invoice).toEqual({ key: chave, xml_content: "<nfeProc>ok</nfeProc>" });
    // observação com o complemento completo, complemento curto
    expect(opc1.reminder).toBe("Portao de carr, ao lado da 9da");
    expect((carrinhos[1].body.to as Record<string, unknown>).complement).toBe("Portao de carr, ao");
  });

  it("sem XML do Bling: não cobra nada e diz o caminho, sem mandar conferir CNPJ", async () => {
    respostasDoCarrinho = [recusaXml];
    const r = await meBuyShipment({
      ...base,
      buscarXmlDaNota: async () => ({ ok: false as const, error: "Bling fora do ar" }),
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/exige o arquivo XML/);
    expect(r.error).toMatch(/outra transportadora/);
    expect(r.error).not.toMatch(/CNPJ/);
    expect(corpos.some((c) => c.path.endsWith("/checkout"))).toBe(false);
  });

  it("recusada de novo com o XML: diz e não tenta uma terceira vez", async () => {
    respostasDoCarrinho = [recusaXml, recusaXml, recusaXml];
    const r = await meBuyShipment({
      ...base,
      buscarXmlDaNota: async () => ({ ok: true as const, xml: "<nfeProc/>" }),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Mandamos o XML/);
    if (!r.ok) expect(r.error).toMatch(/obrigat/);
    expect(corpos.filter((c) => c.path.endsWith("/me/cart"))).toHaveLength(2);
  });

  it("sem nota, o XML nem é procurado", async () => {
    respostasDoCarrinho = [recusaXml];
    const buscar = vi.fn();
    const r = await meBuyShipment({ ...base, nfeKey: null, buscarXmlDaNota: buscar });
    expect(r.ok).toBe(false);
    expect(buscar).not.toHaveBeenCalled();
  });
});
