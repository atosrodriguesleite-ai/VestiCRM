import webpush from "web-push";
import { after } from "next/server";
import { db } from "./db";

/**
 * Web Push — notifica o celular do lojista quando um pedido vira PAGO.
 * Requer as variáveis de ambiente VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
 * (e opcionalmente VAPID_SUBJECT). Sem elas, tudo vira no-op silencioso.
 */

const PUBLIC = process.env.VAPID_PUBLIC_KEY?.trim();
const PRIVATE = process.env.VAPID_PRIVATE_KEY?.trim();
const SUBJECT = process.env.VAPID_SUBJECT?.trim() || "mailto:contato@atacadopro.com";

let ready = false;
export function pushConfigured(): boolean {
  if (ready) return true;
  if (!PUBLIC || !PRIVATE) return false;
  webpush.setVapidDetails(SUBJECT, PUBLIC, PRIVATE);
  ready = true;
  return true;
}

export function vapidPublicKey(): string | null {
  return PUBLIC ?? null;
}

export async function saveSubscription(input: {
  companyId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}) {
  await db.pushSubscription.upsert({
    where: { endpoint: input.endpoint },
    create: {
      companyId: input.companyId,
      userId: input.userId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? null,
    },
    update: {
      companyId: input.companyId,
      userId: input.userId,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? null,
    },
  });
}

export async function removeSubscription(endpoint: string) {
  await db.pushSubscription.deleteMany({ where: { endpoint } });
}

type Payload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
};

/**
 * Envia para os dispositivos de UMA pessoa.
 *
 * A agenda do dia é individual — "você tem 7 clientes para chamar" só faz
 * sentido para quem tem as 7. Mandar para a loja inteira faria cada vendedora
 * receber a conta das outras e desligar a notificação na primeira semana.
 */
export async function sendToUser(userId: string, payload: Payload): Promise<ResultadoDoEnvio> {
  if (!pushConfigured()) return { ...NADA_ENVIADO, skipped: true };
  const subs = await db.pushSubscription.findMany({ where: { userId } });
  return enviarPara(subs, payload);
}

/** Envia uma notificação para todos os dispositivos inscritos da loja. */
export async function sendToCompany(companyId: string, payload: Payload): Promise<ResultadoDoEnvio> {
  if (!pushConfigured()) return { ...NADA_ENVIADO, skipped: true };
  const subs = await db.pushSubscription.findMany({ where: { companyId } });
  return enviarPara(subs, payload);
}

/**
 * O que aconteceu com um envio (RN-118). Antes só voltava `sent`, e toda
 * falha era engolida: chave recusada, serviço fora do ar e inscrição morta
 * davam o mesmo silêncio de "ninguém inscrito".
 */
export type ResultadoDoEnvio = {
  /** aparelhos que o serviço de push ACEITOU */
  sent: number;
  /** quantas inscrições havia */
  inscricoes: number;
  /** inscrições mortas (404/410), já apagadas */
  mortas: number;
  /** recusas e erros que NÃO são inscrição morta (403 chave, 429, 5xx, tempo esgotado) */
  falhas: number;
  /** o primeiro motivo de falha, curto, sem dado de ninguém */
  motivo: string | null;
  skipped?: boolean;
};
const NADA_ENVIADO: ResultadoDoEnvio = { sent: 0, inscricoes: 0, mortas: 0, falhas: 0, motivo: null };

/** O motivo da recusa em poucas palavras: o código do serviço de push, ou o tipo do erro. */
export function motivoDaFalha(err: unknown): string {
  const e = err as { statusCode?: number; code?: string; name?: string; message?: string };
  if (typeof e?.statusCode === "number") return `resposta ${e.statusCode}`;
  if (/timed? ?out|timeout/i.test(`${e?.code ?? ""} ${e?.name ?? ""} ${e?.message ?? ""}`)) return "tempo esgotado";
  return (e?.code || e?.name || "erro de rede").toString().slice(0, 40);
}

async function enviarPara(
  subs: { endpoint: string; p256dh: string; auth: string }[],
  payload: Payload
): Promise<ResultadoDoEnvio> {
  if (subs.length === 0) return { ...NADA_ENVIADO };

  const body = JSON.stringify(payload);
  let sent = 0;
  let mortas = 0;
  let falhas = 0;
  let motivo: string | null = null;
  await Promise.all(
    subs.map(async (s) => {
      try {
        // teto de 5s: um endpoint de push pendurado segurava a função até o
        // limite da Vercel (achado da revisão de performance)
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          body,
          { timeout: 5000 }
        );
        sent++;
      } catch (err: unknown) {
        // 404/410 = inscrição morta (app desinstalado/permissão revogada)
        const code = (err as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) {
          mortas++;
          await db.pushSubscription.deleteMany({ where: { endpoint: s.endpoint } }).catch(() => {});
        } else {
          falhas++;
          motivo ??= motivoDaFalha(err);
        }
      }
    })
  );
  return { sent, inscricoes: subs.length, mortas, falhas, motivo };
}

/**
 * O AVISO DE VENDA NUNCA SE PERDE NO CONGELAMENTO DA VERCEL.
 *
 * Relato do dono (11/09/2026): "marquei uma venda como pago e não recebi a
 * notificação no celular". O envio era chamado SOLTO, logo antes de a rota
 * responder — e a Vercel congela a função junto com a resposta: o pedido ao
 * serviço de push, que é uma chamada HTTP, ficava pela metade e o celular
 * nunca tocava. Às vezes dava tempo, às vezes não: exatamente o "às vezes
 * chega" que ninguém consegue reproduzir. É o MESMO buraco que a porta única
 * do Financeiro já tinha fechado (RN-033), com a mesma cura: o trabalho vai
 * no `after()` do Next, que a Vercel espera terminar.
 *
 * Vale para TODA porta que fecha uma venda: marcar pago na tela, Pix
 * confirmado pelo gateway e venda da loja online. E "pago" é QUALQUER status
 * pago (RN-001: pago, em produção, separação, enviado, entregue) — quem
 * decide é `enteringPaid` na rota do pedido, com a lista PAID_ORDER_STATUSES.
 */
export function avisarVendaPagaSemQuebrar(
  companyId: string,
  order: { id: string; number: number; total: number; customerName: string }
): void {
  after(() =>
    notifySalePaid(companyId, order).catch((e) =>
      console.error("[push] falhou ao avisar a venda", order.id, e)
    )
  );
}

/** Notificação de venda paga (o "ka-ching" 💰). Prefira `avisarVendaPagaSemQuebrar`. */
export async function notifySalePaid(
  companyId: string,
  order: { id: string; number: number; total: number; customerName: string }
) {
  const brl = `R$ ${order.total.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
  const r = await sendToCompany(companyId, {
    title: "💰 Venda recebida!",
    body: `Pedido #${String(order.number).padStart(4, "0")} · ${order.customerName} · ${brl}`,
    url: `/pedidos/${order.id}`,
    tag: `venda-${order.id}`,
  });
  await registrarAvisoQueNaoChegou(companyId, order.number, r);
  return r;
}

/**
 * O AVISO DE VENDA QUE NÃO CHEGOU DEIXA RASTRO (RN-118): linha na Central de
 * Comunicação da loja quando havia aparelho inscrito e algum não recebeu.
 * Loja sem ninguém inscrito não registra nada (é o normal de quem não usa),
 * e o servidor sem as chaves também não (seria uma linha por venda de toda loja).
 */
export function avisoNaoChegou(r: ResultadoDoEnvio): boolean {
  return !r.skipped && r.inscricoes > 0 && r.mortas + r.falhas > 0;
}

async function registrarAvisoQueNaoChegou(companyId: string, numero: number, r: ResultadoDoEnvio): Promise<void> {
  if (!avisoNaoChegou(r)) return;
  await db.commEvent
    .create({
      data: {
        companyId,
        direction: "OUT",
        type: "push.venda-nao-entregue",
        status: r.sent > 0 ? "OK" : "ERRO",
        payload: JSON.stringify({ pedido: numero, inscricoes: r.inscricoes, enviadas: r.sent, vencidas: r.mortas, falhas: r.falhas }),
        error:
          r.falhas > 0
            ? `O serviço de notificações recusou ${r.falhas} ${r.falhas === 1 ? "envio" : "envios"} (${r.motivo ?? "sem motivo"}).`
            : `${r.mortas} ${r.mortas === 1 ? "aparelho estava com a inscrição vencida" : "aparelhos estavam com a inscrição vencida"}: ela volta sozinha quando a pessoa abrir o sistema nele.`,
      },
    })
    .catch(() => {});
}
