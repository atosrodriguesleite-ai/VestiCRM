import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const banco = vi.hoisted(() => ({
  comprados: [] as Array<{ meOrderId: string; meStatus: string | null }>,
  falha: false,
}));

vi.mock("@/lib/db", () => ({
  db: {
    melhorEnvioConnection: {
      findUnique: async () => ({ accessToken: "tok", expiresAt: null, refreshToken: null }),
    },
    shipping: {
      findMany: async ({ where }: { where: { meOrderId: { in: string[] } } }) => {
        if (banco.falha) throw new Error("banco fora");
        return banco.comprados.filter((s) => where.meOrderId.in.includes(s.meOrderId));
      },
    },
  },
}));
vi.mock("@/lib/crypto", () => ({
  encryptSecret: (s: string) => s,
  decryptSecret: (s: string) => s,
}));

import { recusaChaveJaNoCarrinho, itensDoCarrinhoComAChave } from "../envios/etiqueta-texto";
import { meBuyShipment } from "../melhorenvio";

// A sobra no carrinho do Melhor Envio (texto da RN-016 no CLAUDE.md; o
// guardião da regra é etiqueta-com-nfe.test.ts)

/**
 * Relato do dono (30/12/2026): a compra da etiqueta com nota voltou "Esta
 * chave de NF-e já está em outro item do seu carrinho" — sobra de uma
 * tentativa anterior que entrou no carrinho e não foi paga —, e a tela
 * mandava conferir o CNPJ, que não tinha nada a ver.
 */

const chave = "35240114200166000187550010000000015123456789";
const outraChave = "35240114200166000187550010000000025123456780";
const FRASE_DO_ME =
  "Esta chave de NF-e já está em outro item do seu carrinho. Remova o envio duplicado ou informe uma nova chave.";

describe("a recusa e a leitura do carrinho", () => {
  it("reconhece a recusa da chave que já está no carrinho", () => {
    expect(recusaChaveJaNoCarrinho(FRASE_DO_ME)).toBe(true);
    expect(recusaChaveJaNoCarrinho(`${FRASE_DO_ME} — ${FRASE_DO_ME}`)).toBe(true);
    expect(recusaChaveJaNoCarrinho("Saldo insuficiente")).toBe(false);
    expect(recusaChaveJaNoCarrinho("Chave da nota fiscal inválida")).toBe(false);
    expect(recusaChaveJaNoCarrinho("Seu carrinho está vazio")).toBe(false);
    // fala de carrinho e de nota, mas é OUTRA recusa: a frase não pode trocar
    expect(
      recusaChaveJaNoCarrinho("Não foi possível adicionar ao carrinho: nota fiscal inválida")
    ).toBe(false);
    expect(
      recusaChaveJaNoCarrinho("Erro no carrinho: conferir os dados do destinatário")
    ).toBe(false);
    expect(recusaChaveJaNoCarrinho("This invoice key is already in another cart item")).toBe(
      true
    );
  });

  it("item que a lista diz que NÃO está pendente não é sobra", () => {
    const itens = [
      { id: "pendente", status: "pending", invoice: { key: chave } },
      { id: "pago", status: "released", invoice: { key: chave } },
      { id: "postado", status: "posted", invoice: { key: chave } },
      { id: "sem-status", invoice: { key: chave } },
    ];
    expect(itensDoCarrinhoComAChave(itens, chave)).toEqual(["pendente", "sem-status"]);
  });

  it("acha o item pela chave, em lista solta ou paginada, onde quer que ela esteja", () => {
    const itens = [
      { id: "a", invoice: { key: chave } },
      { id: "b", invoice: { key: outraChave } },
      { id: "c", options: { invoice: { key: chave } } },
      { invoice: { key: chave } }, // sem id: não dá para tirar
      { id: 7, invoice: { key: chave } }, // id que não é texto
    ];
    expect(itensDoCarrinhoComAChave(itens, chave)).toEqual(["a", "c"]);
    expect(itensDoCarrinhoComAChave({ data: itens, last_page: 1 }, chave)).toEqual(["a", "c"]);
  });

  it("resposta torta ou chave torta não devolvem nada", () => {
    expect(itensDoCarrinhoComAChave(null, chave)).toEqual([]);
    expect(itensDoCarrinhoComAChave({ message: "erro" }, chave)).toEqual([]);
    expect(itensDoCarrinhoComAChave([{ id: "a", x: "123" }], "123")).toEqual([]);
    expect(itensDoCarrinhoComAChave([{ id: "a" }], "")).toEqual([]);
  });
});

describe("compra da etiqueta: a nota que já está no carrinho", () => {
  const chamadas: Array<{ metodo: string; path: string }> = [];
  let respostasDoCarrinho: Array<{ status: number; body: unknown }> = [];
  let listaDoCarrinho: { status: number; body: unknown } = { status: 200, body: [] };
  let statusDoDelete = 200;
  let statusDoCheckout = 200;

  beforeEach(() => {
    chamadas.length = 0;
    banco.comprados = [];
    banco.falha = false;
    listaDoCarrinho = { status: 200, body: [] };
    statusDoDelete = 200;
    statusDoCheckout = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        const metodo = init?.method ?? "GET";
        chamadas.push({ metodo, path });
        const json = (status: number, b: unknown) =>
          new Response(JSON.stringify(b), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        if (path.endsWith("/me/cart") && metodo === "GET")
          return json(listaDoCarrinho.status, listaDoCarrinho.body);
        if (path.endsWith("/me/cart")) {
          const r = respostasDoCarrinho.shift() ?? { status: 200, body: { id: "novo", price: 30 } };
          return json(r.status, r.body);
        }
        if (metodo === "DELETE") return json(statusDoDelete, {});
        if (path.endsWith("/me/shipment/checkout")) return json(statusDoCheckout, {});
        if (path.endsWith("/me/shipment/print")) return json(200, { url: "https://etiqueta" });
        return json(200, {});
      })
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const pessoa = {
    name: "Loja",
    cpf: "04565718766",
    cnpj: null,
    phone: null,
    email: null,
    zip: "01000000",
    street: "Rua A",
    number: "1",
    complement: null,
    district: "Centro",
    city: "São Paulo",
    state: "SP",
  };
  const base = {
    companyId: "loja",
    serviceId: 1,
    from: pessoa,
    to: { ...pessoa, name: "Susana" },
    items: [{ name: "Regata", quantity: 2, unitPrice: 30 }],
    weightKg: 1,
    insuranceValue: 60,
    orderLabel: "Pedido #1",
    nfeKey: chave,
  };
  const recusa = { status: 422, body: { message: FRASE_DO_ME, errors: { invoice: [FRASE_DO_ME] } } };
  const apagados = () => chamadas.filter((c) => c.metodo === "DELETE").map((c) => c.path);
  const carrinhosPedidos = () =>
    chamadas.filter((c) => c.metodo === "POST" && c.path.endsWith("/me/cart")).length;
  const pagou = () => chamadas.some((c) => c.path.endsWith("/me/shipment/checkout"));

  it("tira a sobra do carrinho, pede de novo e compra", async () => {
    respostasDoCarrinho = [recusa, { status: 200, body: { id: "novo", price: 41 } }];
    listaDoCarrinho = {
      status: 200,
      body: { data: [{ id: "sobra", invoice: { key: chave } }, { id: "outro", invoice: { key: outraChave } }] },
    };
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.meOrderId).toBe("novo");
      expect(r.nfeKey).toBe(chave);
    }
    // só o item DESTA nota sai; o envio de outro pedido fica no carrinho
    expect(apagados()).toEqual(["/api/v2/me/cart/sobra"]);
    expect(carrinhosPedidos()).toBe(2);
  });

  it("não achou a sobra: não paga nada e diz o caminho, sem mandar conferir CNPJ", async () => {
    respostasDoCarrinho = [recusa];
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/carrinho/i);
      expect(r.error).toMatch(/melhorenvio\.com\.br/);
      expect(r.error).not.toMatch(/CNPJ/);
    }
    expect(apagados()).toEqual([]);
    expect(carrinhosPedidos()).toBe(1);
    expect(pagou()).toBe(false);
  });

  it("a lista do carrinho falhou: mesma frase, nada apagado", async () => {
    respostasDoCarrinho = [recusa];
    listaDoCarrinho = { status: 500, body: { message: "erro" } };
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/não deu para tirá-lo daqui/);
    expect(apagados()).toEqual([]);
    expect(pagou()).toBe(false);
  });

  it("a retirada foi recusada: não pede de novo nem paga", async () => {
    respostasDoCarrinho = [recusa];
    listaDoCarrinho = { status: 200, body: [{ id: "sobra", invoice: { key: chave } }] };
    statusDoDelete = 500;
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    expect(carrinhosPedidos()).toBe(1);
    expect(pagou()).toBe(false);
  });

  it("envio que consta aqui como comprado NÃO é apagado", async () => {
    respostasDoCarrinho = [recusa];
    listaDoCarrinho = { status: 200, body: [{ id: "pago", invoice: { key: chave } }] };
    banco.comprados = [{ meOrderId: "pago", meStatus: "GERANDO" }];
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    expect(apagados()).toEqual([]);
    expect(pagou()).toBe(false);
  });

  it("sem conseguir conferir no banco, não apaga nada", async () => {
    respostasDoCarrinho = [recusa];
    listaDoCarrinho = { status: 200, body: [{ id: "sobra", invoice: { key: chave } }] };
    banco.falha = true;
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    expect(apagados()).toEqual([]);
  });

  it("tirou a sobra e a recusa voltou igual: para, sem laço", async () => {
    respostasDoCarrinho = [recusa, recusa];
    listaDoCarrinho = { status: 200, body: [{ id: "sobra", invoice: { key: chave } }] };
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    expect(carrinhosPedidos()).toBe(2);
    expect(pagou()).toBe(false);
  });

  it("tirou a sobra e veio OUTRA recusa: é ela que aparece", async () => {
    respostasDoCarrinho = [recusa, { status: 422, body: { message: "CEP de destino inválido" } }];
    listaDoCarrinho = { status: 200, body: [{ id: "sobra", invoice: { key: chave } }] };
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("CEP de destino inválido");
  });

  it("pagamento recusado: a retirada do carrinho tenta duas vezes", async () => {
    respostasDoCarrinho = [{ status: 200, body: { id: "novo", price: 30 } }];
    statusDoCheckout = 422;
    statusDoDelete = 500;
    const r = await meBuyShipment(base);
    expect(r.ok).toBe(false);
    expect(apagados()).toEqual(["/api/v2/me/cart/novo", "/api/v2/me/cart/novo"]);
  });
});
