import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

// Guarda RN-119
/**
 * FIGURINHAS DA LOJA NA CENTRAL (pedido do dono, 18/12/2026): salvar as
 * figurinhas do WhatsApp e usar nas conversas. O que este teste prende: o
 * que é figurinha, o que entra na coleção, de quem é a coleção (a loja) e
 * que a figurinha sai como FIGURINHA, não como foto.
 */

type Fig = { id: string; companyId: string; hash: string; dataUrl: string; animada: boolean; bytes: number; criadaPorId: string | null; criadaPor: string | null };
const banco: Fig[] = [];
vi.mock("@/lib/db", () => ({
  db: {
    figurinha: {
      findUnique: async ({ where }: { where: { companyId_hash: { companyId: string; hash: string } } }) =>
        banco.find((f) => f.companyId === where.companyId_hash.companyId && f.hash === where.companyId_hash.hash) ?? null,
      count: async ({ where }: { where: { companyId: string } }) => banco.filter((f) => f.companyId === where.companyId).length,
      create: async ({ data }: { data: Omit<Fig, "id"> }) => {
        const f = { ...data, id: `f${banco.length + 1}` };
        banco.push(f);
        return f;
      },
      findMany: async ({ where }: { where: { companyId: string } }) => banco.filter((f) => f.companyId === where.companyId),
    },
  },
}));

const png = () =>
  sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
const url = (b: Buffer, mime = "image/png") => `data:${mime};base64,${b.toString("base64")}`;
const ana = { id: "u1", name: "Ana" };

beforeEach(() => {
  banco.length = 0;
});

describe("o que é figurinha", () => {
  it("é a IMAGEM com o texto [figurinha] — a mesma marca do que chega da cliente", async () => {
    const { ehFigurinha, MARCADOR_DA_FIGURINHA } = await import("../figurinhas-regra");
    expect(ehFigurinha({ mediaType: "IMAGE", body: MARCADOR_DA_FIGURINHA })).toBe(true);
    expect(ehFigurinha({ mediaType: "IMAGE", body: "📷 Imagem" })).toBe(false);
    expect(ehFigurinha({ mediaType: "TEXT", body: MARCADOR_DA_FIGURINHA })).toBe(false);
    // o leitor do webhook grava exatamente essa marca
    expect(readFileSync(join(process.cwd(), "src/lib/comm/wa-message.ts"), "utf8")).toContain(`text: "${MARCADOR_DA_FIGURINHA}"`);
  });

  it("WebP se reconhece pelo CONTEÚDO, e a animada pela bandeira do arquivo", async () => {
    const { ehWebp, webpAnimado } = await import("../figurinhas-regra");
    const parado = await sharp(await png()).webp().toBuffer();
    expect(ehWebp(parado)).toBe(true);
    expect(webpAnimado(parado)).toBe(false);
    expect(ehWebp(await png())).toBe(false);
    expect(ehWebp(Buffer.from("<html>RIFFxxxxWEBP"))).toBe(false);
    const animado = Buffer.from(parado);
    // cabeçalho VP8X com a bandeira de animação
    const vp8x = Buffer.concat([parado.subarray(0, 12), Buffer.from("VP8X"), Buffer.from([10, 0, 0, 0, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0])]);
    expect(webpAnimado(vp8x)).toBe(true);
    expect(webpAnimado(animado)).toBe(false);
  });
});

describe("salvar na coleção da loja", () => {
  it("imagem comum vira WebP de 512 × 512, inteira (sem cortar)", async () => {
    const { salvarFigurinha } = await import("../figurinhas");
    const r = await salvarFigurinha("loja", ana, url(await png()));
    expect(r.ok).toBe(true);
    const salvo = Buffer.from(banco[0].dataUrl.split(",")[1], "base64");
    const meta = await sharp(salvo).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 512, 512]);
    expect(banco[0]).toMatchObject({ companyId: "loja", criadaPorId: "u1", criadaPor: "Ana", animada: false });
  });

  it("WebP que já é figurinha entra como está (a animada não é reconvertida)", async () => {
    const { salvarFigurinha } = await import("../figurinhas");
    const webp = await sharp(await png()).resize(512, 512).webp().toBuffer();
    await salvarFigurinha("loja", ana, url(webp, "image/webp"));
    expect(Buffer.from(banco[0].dataUrl.split(",")[1], "base64").equals(webp)).toBe(true);
  });

  it("WebP SUBIDO fora da medida vira 512 × 512; o que veio de mensagem entra como está", async () => {
    const { salvarFigurinha } = await import("../figurinhas");
    const largo = await sharp({ create: { width: 800, height: 300, channels: 3, background: "#1177cc" } }).webp().toBuffer();
    await salvarFigurinha("loja", ana, url(largo, "image/webp"));
    const meta = await sharp(Buffer.from(banco[0].dataUrl.split(",")[1], "base64")).metadata();
    expect([meta.width, meta.height]).toEqual([512, 512]);
    await salvarFigurinha("outra", ana, url(largo, "image/webp"), { deMensagem: true });
    expect(Buffer.from(banco[1].dataUrl.split(",")[1], "base64").equals(largo)).toBe(true);
  });

  it("a figurinha sai sem reconversão no servidor e o teto do envio cabe na porta", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/lib/comm/evolution.ts", "utf8")).toContain("notConvertSticker: true");
    const { TETO_DO_ENVIO } = await import("../figurinhas-regra");
    expect(TETO_DO_ENVIO * 4 / 3).toBeLessThan(4_400_000);
  });

  it("a mesma figurinha duas vezes fica UMA; em outra loja é outra", async () => {
    const { salvarFigurinha } = await import("../figurinhas");
    const u = url(await png());
    const a = await salvarFigurinha("loja", ana, u);
    const b = await salvarFigurinha("loja", { id: "u2", name: "Bia" }, u);
    expect(a.ok && b.ok && b.jaExistia && a.figurinha.id === b.figurinha.id).toBe(true);
    await salvarFigurinha("outra", ana, u);
    expect(banco.map((f) => f.companyId)).toEqual(["loja", "outra"]);
  });

  it("recusa o que não é imagem (mesmo dizendo que é), o WebP pesado e a coleção cheia", async () => {
    const { salvarFigurinha } = await import("../figurinhas");
    const { TETO_DE_BYTES, TETO_DE_FIGURINHAS } = await import("../figurinhas-regra");
    expect(await salvarFigurinha("loja", ana, url(Buffer.from("<script>alert(1)</script>"), "image/webp"))).toEqual({ ok: false, motivo: "nao-e-imagem" });
    expect(await salvarFigurinha("loja", ana, "texto qualquer")).toEqual({ ok: false, motivo: "nao-e-imagem" });
    const { randomBytes } = await import("node:crypto");
    const gordo = await sharp(randomBytes(512 * 512 * 4), { raw: { width: 512, height: 512, channels: 4 } }).webp({ lossless: true }).toBuffer();
    expect(gordo.length).toBeGreaterThan(TETO_DE_BYTES);
    expect(await salvarFigurinha("loja", ana, url(gordo, "image/webp"))).toEqual({ ok: false, motivo: "pesada" });
    for (let i = 0; i < TETO_DE_FIGURINHAS; i++)
      banco.push({ id: `x${i}`, companyId: "loja", hash: `h${i}`, dataUrl: "", animada: false, bytes: 1, criadaPorId: null, criadaPor: null });
    expect(await salvarFigurinha("loja", ana, url(await png()))).toEqual({ ok: false, motivo: "teto" });
  });
});

describe("a figurinha sai como figurinha", () => {
  const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("o provedor manda pela rota de figurinha do servidor, com a imagem em base64 puro", async () => {
    const pedidos: { url: string; corpo: Record<string, unknown> }[] = [];
    process.env.EVOLUTION_URL = "https://evo.exemplo";
    process.env.EVOLUTION_KEY = "chave-de-teste";
    vi.stubGlobal("fetch", async (u: string, init: { body: string }) => {
      pedidos.push({ url: String(u), corpo: JSON.parse(init.body) });
      return new Response(JSON.stringify({ key: { id: "ABC" } }), { status: 201, headers: { "content-type": "application/json" } });
    });
    const { EvolutionProvider } = await import("../comm/providers");
    const webp = await sharp(await png()).webp().toBuffer();
    const r = await new EvolutionProvider("inst").send({
      to: "5511999998888",
      mediaType: "IMAGE",
      mediaUrl: url(webp, "image/webp"),
      figurinha: true,
    });
    vi.unstubAllGlobals();
    expect(r.ok).toBe(true);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0].url).toContain("/message/sendSticker/inst");
    expect(pedidos[0].corpo).toEqual({ notConvertSticker: true, number: "5511999998888", sticker: webp.toString("base64") });
  });

  it("o motor reconhece a figurinha no envio E no reenvio, e a porta busca a imagem no banco pela loja da sessão", () => {
    const motor = ler("src/lib/comm/engine.ts");
    expect(motor).toContain("figurinha: ehFigurinha({ mediaType: input.mediaType, body: input.body })");
    expect(motor).toContain("figurinha: ehFigurinha(message)");
    const porta = ler("src/app/api/conversations/[id]/messages/route.ts");
    expect(porta).toMatch(/figurinha\.findFirst\(\{\s*where: \{ id: parsed\.data\.figurinhaId, companyId: user\.companyId \}/);
    // toda porta da coleção recorta pela loja da sessão (RN-013)
    for (const p of ["src/app/api/figurinhas/[id]/route.ts", "src/app/api/figurinhas/[id]/img/route.ts"])
      expect(ler(p), p).toContain("companyId: user.companyId");
    // salvar de uma mensagem só de conversa que a pessoa enxerga
    expect(ler("src/app/api/figurinhas/route.ts")).toContain("conversation: conversationScope(user)");
  });
});
