import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Guarda RN-120
/**
 * O AVISO DE VENDA QUE NÃO CHEGA NÃO FICA MUDO (relato do dono, 17/12/2026:
 * "fiz vendas e não caiu notificação"). Três promessas: o envio CONTA o que
 * falhou (antes engolia tudo), a falha deixa rastro na Central da loja, e o
 * aparelho regrava a própria inscrição no servidor.
 */

const enviar = vi.fn();
const subs: { endpoint: string; p256dh: string; auth: string }[] = [];
const apagadas: string[] = [];
const eventos: Record<string, unknown>[] = [];

vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: (...a: unknown[]) => enviar(...a) },
}));
vi.mock("next/server", () => ({ after: (f: () => unknown) => f() }));
vi.mock("@/lib/db", () => ({
  db: {
    pushSubscription: {
      findMany: async () => subs,
      deleteMany: async ({ where }: { where: { endpoint: string } }) => {
        apagadas.push(where.endpoint);
        return { count: 1 };
      },
    },
    commEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        eventos.push(data);
        return data;
      },
    },
  },
}));

const pedido = { id: "o1", number: 12, total: 150, customerName: "Maria" };

async function lib() {
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  return import("../push");
}

beforeEach(() => {
  enviar.mockReset();
  subs.length = 0;
  apagadas.length = 0;
  eventos.length = 0;
});

describe("o envio conta o que aconteceu", () => {
  it("separa enviada, inscrição vencida (apagada) e recusa de verdade", async () => {
    const { notifySalePaid } = await lib();
    subs.push(
      { endpoint: "a", p256dh: "x", auth: "y" },
      { endpoint: "b", p256dh: "x", auth: "y" },
      { endpoint: "c", p256dh: "x", auth: "y" }
    );
    enviar.mockImplementation(async (s: { endpoint: string }) => {
      if (s.endpoint === "b") throw { statusCode: 410 };
      if (s.endpoint === "c") throw { statusCode: 403 };
    });
    const r = await notifySalePaid("loja", pedido);
    expect(r).toMatchObject({ sent: 1, inscricoes: 3, mortas: 1, falhas: 1, motivo: "resposta 403" });
    expect(apagadas).toEqual(["b"]); // a recusada por chave NÃO é apagada
  });

  it("a falha deixa rastro na Central da loja, sem dado da cliente", async () => {
    const { notifySalePaid } = await lib();
    subs.push({ endpoint: "c", p256dh: "x", auth: "y" });
    enviar.mockRejectedValue({ statusCode: 403 });
    await notifySalePaid("loja", pedido);
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ companyId: "loja", type: "push.venda-nao-entregue", status: "ERRO" });
    expect(String(eventos[0].error)).toContain("resposta 403");
    expect(JSON.stringify(eventos[0])).not.toContain("Maria");
  });

  it("tudo entregue, ou loja sem ninguém inscrito, não registra nada", async () => {
    const { notifySalePaid } = await lib();
    await notifySalePaid("loja", pedido); // ninguém inscrito
    subs.push({ endpoint: "a", p256dh: "x", auth: "y" });
    enviar.mockResolvedValue(undefined);
    await notifySalePaid("loja", pedido);
    expect(eventos).toHaveLength(0);
  });

  it("tempo esgotado vira motivo legível", async () => {
    const { motivoDaFalha } = await lib();
    expect(motivoDaFalha({ message: "Socket timeout" })).toBe("tempo esgotado");
    expect(motivoDaFalha({ statusCode: 429 })).toBe("resposta 429");
    expect(motivoDaFalha({ code: "ECONNRESET" })).toBe("ECONNRESET");
  });
});

describe("o aparelho mantém a inscrição em dia", () => {
  it("o freio: confere de novo só depois do intervalo; carimbo torto ou no futuro confere", async () => {
    const { horaDeConferir, MS_ENTRE_CONFERENCIAS } = await import("../push-aparelho");
    const agora = 1_000_000_000_000;
    expect(horaDeConferir(null, agora)).toBe(true);
    expect(horaDeConferir("abc", agora)).toBe(true);
    expect(horaDeConferir(String(agora + 5000), agora)).toBe(true);
    expect(horaDeConferir(String(agora - 1000), agora)).toBe(false);
    expect(horaDeConferir(String(agora - MS_ENTRE_CONFERENCIAS), agora)).toBe(true);
  });

  it("inscrição feita com OUTRA chave é reconhecida (todo envio dela seria recusado)", async () => {
    const { mesmaChave } = await import("../push-aparelho");
    const k = new Uint8Array([1, 2, 3]);
    expect(mesmaChave(new Uint8Array([1, 2, 3]).buffer, k)).toBe(true);
    expect(mesmaChave(new Uint8Array([1, 2, 4]).buffer, k)).toBe(false);
    expect(mesmaChave(new Uint8Array([1, 2]).buffer, k)).toBe(false);
    expect(mesmaChave(null, k)).toBe(true); // aparelho que não informa: não refaz à toa
  });

  it("sem navegador (servidor) não faz nada e não lança", async () => {
    const { manterInscricaoEmDia } = await import("../push-aparelho");
    expect(await manterInscricaoEmDia()).toBe("sem-suporte");
  });

  it("a frase do teste diz o que houve e o caminho", async () => {
    const { fraseDoTeste } = await import("../push-aparelho");
    const base = { configurado: true, inscricoes: 1, enviadas: 0, mortas: 0, falhas: 0, motivo: null };
    expect(fraseDoTeste({ ...base, configurado: false }).texto).toContain("chaves");
    expect(fraseDoTeste({ ...base, inscricoes: 0 }).texto).toContain("Nenhum aparelho");
    expect(fraseDoTeste({ ...base, enviadas: 1 })).toMatchObject({ ok: true });
    expect(fraseDoTeste({ ...base, mortas: 1 }).texto).toContain("vencido");
    const recusa = fraseDoTeste({ ...base, falhas: 1, motivo: "resposta 403" });
    expect(recusa.ok).toBe(false);
    expect(recusa.texto).toContain("resposta 403");
  });

  it("todo aparelho logado confere a inscrição, e o cartão confere o SERVIDOR antes de dizer 'ativadas'", () => {
    const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    expect(ler("src/components/registrar-sw.tsx")).toContain("manterInscricaoEmDia()");
    const cartao = ler("src/app/(app)/configuracoes/sale-notifications.tsx");
    expect(cartao).toContain("manterInscricaoEmDia({ forcar: true })");
    expect(cartao).toContain("/api/push/teste");
    // o arquivo do navegador não puxa o servidor
    expect(ler("src/lib/push-aparelho.ts")).not.toMatch(/from "\.\/(db|push)"/);
  });
});
