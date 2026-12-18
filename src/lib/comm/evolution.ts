import crypto from "crypto";
import { db } from "../db";
import { telefoneDoJid } from "./lid";

/**
 * WhatsApp SEM API oficial — conexão estilo "WhatsApp Web que nunca fecha",
 * via servidor Evolution API (self-hosted, configurado nas variáveis de
 * ambiente da plataforma). Cada loja tem UMA instância própria.
 *
 * Segurança em camadas:
 *  1. Termo de aceite obrigatório ANTES do QR (registro permanente em
 *     WhatsappConsent: quem, quando, IP, versão do texto).
 *  2. Proteção anti-banimento SEM travar o vendedor (janela de atendimento):
 *     resposta a quem chamou (24h) sai na hora; só o envio proativo/frio
 *     recebe um ritmo humano com intervalo variável (paceProactiveSend).
 *     Não há teto de mensagens — venda consultiva precisa de volume.
 *  3. Webhook autenticado por token único por loja (rota /webhook/[token]).
 *
 * O modo com API oficial (Meta Cloud API) continua existindo ao lado — a
 * loja escolhe o provedor; o resto do sistema não muda.
 */

// ---- Termo de aceite -------------------------------------------------------

export const TERMO_WA_VERSAO = "1.0";

export const TERMO_WA_TEXTO = `TERMO DE USO — CONEXÃO DE WHATSAPP SEM API OFICIAL (v${TERMO_WA_VERSAO})

1. COMO FUNCIONA. Esta conexão liga o número de WhatsApp da sua loja ao
sistema por tecnologia equivalente ao WhatsApp Web ("conexão não oficial").
Ela NÃO utiliza a API oficial da Meta.

2. RISCO DE BLOQUEIO. O uso de conexões não oficiais viola os termos de
serviço do WhatsApp/Meta. A Meta pode suspender temporariamente ou BANIR
DEFINITIVAMENTE o número conectado, A QUALQUER MOMENTO E SEM AVISO PRÉVIO,
a critério exclusivo dela. O risco aumenta muito com disparos em massa para
pessoas que não iniciaram conversa com a loja.

3. RECOMENDAÇÕES DE SEGURANÇA. (a) Use um número DEDICADO à loja, e não o
número pessoal; (b) número novo deve ser "aquecido": usado normalmente no
aplicativo por 1 a 2 semanas antes de conectar; (c) priorize responder quem
chamou primeiro; evite mensagens frias em volume; (d) o sistema aplica
espaçamento mínimo entre envios e um teto diário por segurança — esses
limites fazem parte desta proteção e não devem ser contornados.

4. RESPONSABILIDADE. A escolha pela conexão não oficial é do lojista. A
plataforma não controla e não responde pelas decisões da Meta, incluindo
suspensões ou banimentos do número, nem por perdas decorrentes. Para
operação sem esse risco, a plataforma oferece (ou oferecerá) o modo com a
API oficial da Meta, com custos próprios da Meta.

5. DADOS. As conversas trafegam pelo servidor de conexão da plataforma
exclusivamente para funcionamento do CRM (recebimento, envio e histórico) e
são armazenadas com o mesmo sigilo dos demais dados da loja.

6. REGISTRO. Este aceite fica registrado (nome, usuário, data/hora, IP e
versão deste texto) como comprovação de ciência dos pontos acima.`;

export const TERMO_WA_SHA = crypto
  .createHash("sha256")
  .update(TERMO_WA_TEXTO)
  .digest("hex")
  .slice(0, 16);

// ---- Ritmo de envio anti-bloqueio -----------------------------------------
// Filosofia: RESPOSTA a quem te chamou (janela de 24h) sai NA HORA — é o grosso
// do atendimento e é baixo risco. Só o envio PROATIVO/frio (primeiro contato,
// disparo) recebe um "ritmo humano" (intervalo variável) pra o número não
// parecer robô. NÃO há teto fixo de mensagens: venda consultiva precisa de
// volume. Isso protege o número sem travar o vendedor.

export const WA_JANELA_HORAS = 24; // janela de atendimento (o cliente falou primeiro)
export const WA_GAP_MIN_SEG = 4; // ritmo humano dos envios proativos — mínimo
export const WA_GAP_MAX_SEG = 9; // ritmo humano dos envios proativos — máximo

/**
 * Aplica o "ritmo humano" a um envio PROATIVO (frio): espera um intervalo
 * VARIÁVEL desde o último envio da loja e registra o horário. Espera no
 * servidor (não devolve erro), então nunca "trava" o vendedor com um aviso.
 * Respostas dentro da janela de atendimento NÃO chamam esta função (saem já).
 */
export async function paceProactiveSend(companyId: string): Promise<void> {
  const s = await db.commSettings.findUnique({ where: { companyId } });
  if (!s) return;
  const gapMs =
    (WA_GAP_MIN_SEG + Math.random() * (WA_GAP_MAX_SEG - WA_GAP_MIN_SEG)) * 1000;
  if (s.waLastSentAt) {
    const desde = Date.now() - s.waLastSentAt.getTime();
    if (desde < gapMs) await new Promise((r) => setTimeout(r, gapMs - desde));
  }
  const hoje = new Date().toISOString().slice(0, 10);
  await db.commSettings.update({
    where: { companyId },
    data: {
      waLastSentAt: new Date(),
      waSentDate: hoje,
      waSentToday: (s.waSentDate === hoje ? s.waSentToday : 0) + 1, // contador só informativo
    },
  });
}

import { requisicaoNaoSaiu, tempoEsgotado } from "./entrega-incerta";

// ---- Cliente do servidor Evolution ----------------------------------------

export function evolutionEnv() {
  const url = process.env.EVOLUTION_URL?.trim().replace(/\/$/, "") || null;
  const key = process.env.EVOLUTION_KEY?.trim() || null;
  return { url, key, configured: Boolean(url && key) };
}

export function appBaseUrl() {
  return (
    process.env.APP_URL?.trim().replace(/\/$/, "") ||
    process.env.MAIN_SITE_URL?.trim().replace(/\/$/, "") ||
    "https://www.atacadopro.com"
  );
}

/**
 * `incerto` = NÃO SABEMOS se a mensagem chegou.
 *
 * O tempo de espera estourou: o servidor Evolution pode ter recebido e
 * entregue normalmente, e só a RESPOSTA que não voltou a tempo. Isso é
 * completamente diferente de "o servidor recusou".
 *
 * Já causou incidente real: tratar timeout como falha fazia o código
 * reenviar sozinho e a cliente receber a MESMA mensagem duas vezes.
 * Quem for reenviar (automático ou manual) tem que olhar esta bandeira.
 */
async function evo<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  timeoutMs = 45_000,
  /**
   * Só para ENVIO: uma segunda tentativa quando a conexão nem chegou a ser
   * feita (RN-048). É seguro porque nesse caso a mensagem com certeza não
   * saiu; qualquer outro erro NUNCA é repetido sozinho. Leitura não usa: ela
   * roda dentro de webhook com orçamento curto, e esperar de novo comeria o
   * tempo das mensagens seguintes.
   */
  tentarDeNovoSeNaoSaiu = false
): Promise<{ ok: boolean; status: number; data: T | null; incerto?: boolean; naoSaiu?: boolean }> {
  const { url, key } = evolutionEnv();
  if (!url || !key) return { ok: false, status: 0, data: null };
  const uma = async (tetoDaVez: number) => {
    try {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: { "Content-Type": "application/json", apikey: key },
        ...(body ? { body: JSON.stringify(body) } : {}),
        // teto de segurança: mídia grande + conversão demoram, mas nunca podem
        // segurar a função até ser morta no meio (erro na tela + envio no ar)
        signal: AbortSignal.timeout(tetoDaVez),
      });
      const data = (await res.json().catch(() => null)) as T | null;
      return { ok: res.ok, status: res.status, data };
    } catch (e) {
      // tempo esgotado → pode ter chegado. Conexão que nem se estabeleceu →
      // não saiu do lugar, e SÓ essa dá para repetir sem risco de duplicar.
      return {
        ok: false,
        status: 0,
        data: null,
        incerto: tempoEsgotado(e),
        naoSaiu: requisicaoNaoSaiu(e),
      };
    }
  };
  const comecou = Date.now();
  const r = await uma(timeoutMs);
  if (r.ok || !tentarDeNovoSeNaoSaiu || !r.naoSaiu) return r;
  // A SEGUNDA TENTATIVA CABE NO MESMO ORÇAMENTO. O teto de 50s foi escolhido
  // para a função de 60s não morrer no meio (erro na tela com o envio no ar);
  // dar um teto NOVO à segunda tentativa poderia somar 50s + 50s e devolver
  // exatamente esse problema — a falha de conexão nem sempre é instantânea
  // (DNS lento, conectar que estoura). Então o que sobra do relógio é o teto
  // dela, e sem sobra não há segunda tentativa (achado da revisão, 03/09/2026).
  const sobra = timeoutMs - (Date.now() - comecou) - MS_ANTES_DE_TENTAR_DE_NOVO;
  if (sobra < MS_MINIMO_PARA_TENTAR_DE_NOVO) return r;
  // o servidor de conexão cai por alguns instantes e volta: esperar um pouco
  // e tentar UMA vez resolve sem a vendedora saber que houve soluço
  await new Promise((ok) => setTimeout(ok, MS_ANTES_DE_TENTAR_DE_NOVO));
  return uma(sobra);
}

/** Sem pelo menos isto de relógio sobrando, não vale tentar de novo. */
const MS_MINIMO_PARA_TENTAR_DE_NOVO = 5_000;

/** Espera antes da segunda tentativa do envio que não saiu do lugar. */
const MS_ANTES_DE_TENTAR_DE_NOVO = 1_500;

// mídia demora mais que texto (upload + conversão no servidor de conexão) —
// ganha um teto maior, ainda dentro do orçamento da função (60s)
const EVO_MEDIA_TIMEOUT_MS = 50_000;
// LEITURA de conversas/mensagens: é rápida por natureza. Teto curto de
// propósito — a importação lê dezenas de conversas em sequência, e uma só
// travando por 50s comeria o orçamento inteiro da importação.
const EVO_LEITURA_TIMEOUT_MS = 15_000;
// Busca de UMA mensagem, feita no meio do webhook: tem que ser rápida ou não
// vale a pena — a mensagem editada ainda fica marcada como "editada".
const EVO_BUSCA_RAPIDA_MS = 6_000;

/** Eventos que a loja precisa receber (inclui apagar/editar do cliente). */
export const WEBHOOK_EVENTS = [
  "QRCODE_UPDATED",
  "CONNECTION_UPDATE",
  "MESSAGES_UPSERT",
  "MESSAGES_UPDATE",
  "MESSAGES_DELETE", // cliente apagou uma mensagem
  // MENSAGEM EDITADA (17/09/2026): o servidor Evolution v2 NÃO entrega a
  // edição pelo MESSAGES_UPSERT — ele a reconhece antes, manda SÓ este
  // evento (com o id da mensagem original e o texto novo) e pula o resto.
  // Sem estar assinado aqui, a cliente editava o pedido no WhatsApp e a
  // Central seguia mostrando o texto velho, sem nem dizer "editada".
  "MESSAGES_EDITED",
  // NOME DA CLIENTE: o WhatsApp nem sempre manda o nome junto da primeira
  // mensagem — às vezes ele chega segundos depois, nestes avisos. Sem
  // escutá-los, o contato ficava "Lead 9621" para sempre (Toque Leve,
  // 31/07/2026), mesmo com o nome disponível no servidor.
  "CONTACTS_UPSERT",
  "CONTACTS_UPDATE",
  // O ECO DO ENVIO (RN-106, 18/11/2026): a mensagem enviada PELO SISTEMA não
  // volta como MESSAGES_UPSERT — o servidor liga o WhatsApp com
  // `emitOwnEvents: false` e avisa o envio SÓ por este evento (conferido no
  // código-fonte do Evolution 2.3.7). O teste do eco esperava o upsert, que
  // nunca vinha: alarme falso de "WhatsApp parou" e reinício à toa de conexão
  // boa. Só o pulso lê este aviso — ele não vira bolha (a bolha do envio já
  // existe).
  "SEND_MESSAGE",
] as const;

/**
 * A lista de eventos como TEXTO, para carimbar em `CommSettings.
 * evolutionWebhookEventos` quando a assinatura foi confirmada no servidor.
 * Loja cujo carimbo é diferente desta lista precisa ser reassinada — é o
 * que faz um evento novo chegar às lojas já conectadas sem reconectar.
 */
export const WEBHOOK_EVENTOS_ATUAIS = WEBHOOK_EVENTS.join(",");

function webhookUrl(webhookToken: string) {
  return `${appBaseUrl()}/api/whatsapp/evolution/webhook/${webhookToken}`;
}

/** Cria (ou garante) a instância da loja, já apontando o webhook pra cá. */
export async function evoCreateInstance(instance: string, webhookToken: string, timeoutMs?: number) {
  return evo("POST", "/instance/create", {
    instanceName: instance,
    integration: "WHATSAPP-BAILEYS",
    qrcode: true,
    webhook: {
      url: webhookUrl(webhookToken),
      byEvents: false,
      events: [...WEBHOOK_EVENTS],
    },
  }, timeoutMs);
}

/**
 * Atualiza o webhook de uma instância JÁ criada (ex.: para passar a receber
 * um evento novo sem precisar reconectar). Best-effort — falha em silêncio.
 */
export async function evoSetWebhook(instance: string, webhookToken: string) {
  // mesmo formato de campos que a criação da instância aceita nesta versão
  // do servidor (byEvents/base64, dentro do wrapper "webhook")
  return evo(
    "POST",
    `/webhook/set/${instance}`,
    {
      webhook: {
        enabled: true,
        url: webhookUrl(webhookToken),
        byEvents: false,
        base64: false,
        events: [...WEBHOOK_EVENTS],
      },
    },
    // roda de carona (webhook, vigia): teto curto, senão um servidor lento
    // segurava a mensagem da cliente atrás de uma reassinatura
    EVO_LEITURA_TIMEOUT_MS
  );
}

/** Pede o QR Code de conexão (base64) da instância. */
export async function evoConnect(instance: string, timeoutMs?: number) {
  // `count`: qual código da tentativa é este — o servidor conta (1, 2, 3…)
  return evo<{ base64?: string; code?: string; count?: number }>(
    "GET",
    `/instance/connect/${instance}`,
    undefined,
    timeoutMs
  );
}

/**
 * Versão do servidor Evolution (a raiz responde `{ version }`). Serve para a
 * tela de conexão DIZER qual versão está instalada — o evento de mensagem
 * editada só existe a partir da 2.2, e sem saber a versão a investigação
 * vira chute (17/09/2026).
 */
export async function evoVersao(): Promise<string | null> {
  const r = await evo<{ version?: string }>("GET", "/", undefined, EVO_BUSCA_RAPIDA_MS);
  return r.ok && typeof r.data?.version === "string" ? r.data.version : null;
}

/**
 * Reinicia a conexão da instância no servidor (RN-105) — a sessão salva é
 * reaproveitada, então normalmente não pede QR. É o remédio para a loja
 * "conectada, mas muda": a conexão de pé e o servidor sem avisar o sistema.
 */
export async function evoRestart(instance: string) {
  const r = await evo("POST", `/instance/restart/${instance}`, undefined, EVO_LEITURA_TIMEOUT_MS);
  // versões do servidor já expuseram a rota como PUT: 404/405 no POST tenta o
  // outro verbo antes de dizer que o servidor recusou (achado da revisão)
  if (!r.ok && (r.status === 404 || r.status === 405)) {
    return evo("PUT", `/instance/restart/${instance}`, undefined, EVO_LEITURA_TIMEOUT_MS);
  }
  return r;
}

/**
 * SONDA DA SESSÃO (RN-105): uma chamada que só funciona com a conexão com o
 * WhatsApp VIVA. A leitura do estado (abaixo) devolve o que o servidor guarda
 * na memória e pode dizer "open" com a conexão morta — foi o incidente de
 * 02/11/2026. Aqui o servidor manda o aviso de presença "pausado" para o
 * PRÓPRIO número da loja (ninguém vê; nada aparece no celular de cliente):
 * com a conexão morta ele responde "Connection Closed" (conferido no código
 * do Evolution: a rota passa por `presenceSubscribe`, que exige a conexão
 * aberta). Teto curto: é diagnóstico, não envio.
 */
export async function evoSondarSessao(instance: string, numeroDaLoja: string) {
  return evo(
    "POST",
    `/chat/sendPresence/${instance}`,
    { number: numeroDaLoja.replace(/\D/g, ""), presence: "paused", delay: 0 },
    EVO_BUSCA_RAPIDA_MS
  );
}

/** Estado atual da conexão: open | connecting | close. */
export async function evoState(instance: string, timeoutMs?: number) {
  return evo<{ instance?: { state?: string; ownerJid?: string } }>(
    "GET",
    `/instance/connectionState/${instance}`,
    undefined,
    timeoutMs
  );
}

/** JID do WhatsApp a partir de um telefone (só dígitos). */
export const jidDeNumero = (phone: string) =>
  `${phone.replace(/\D/g, "")}@s.whatsapp.net`;

/**
 * Dados da mensagem CITADA numa resposta.
 *
 * O WhatsApp não aceita citação pela metade: além do id, a citação precisa
 * dizer DE QUEM é a mensagem original (`remoteJid` + `fromMe`) e o conteúdo
 * dela. Mandando só o id, o aparelho recebe uma citação sem autor — e a
 * mensagem pode encalhar no celular da loja como "Aguardando mensagem".
 */
export type CitacaoWA = {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  texto?: string;
};

const corpoDaCitacao = (c: CitacaoWA) =>
  c.texto?.trim() ? { message: { conversation: c.texto.slice(0, 1000) } } : {};

/** Envia texto pelo número conectado da loja (com citação opcional). */
export async function evoSendText(
  instance: string,
  number: string,
  text: string,
  citacao?: CitacaoWA,
  // o padrão de 45s serve ao chat (fila em segundo plano); chamada que segura
  // uma tela — como o código de login — passa um teto curto
  timeoutMs?: number
) {
  return evo<{ key?: { id?: string } }>(
    "POST",
    `/message/sendText/${instance}`,
    {
      number,
      text,
    // responder mensagem específica: o WhatsApp mostra a citação em cima
      ...(citacao
        ? {
            quoted: {
              key: { remoteJid: citacao.remoteJid, fromMe: citacao.fromMe, id: citacao.id },
              ...corpoDaCitacao(citacao),
            },
          }
        : {}),
    },
    timeoutMs,
    true // RN-048: conexão que não saiu do lugar ganha uma segunda tentativa
  );
}

/**
 * Envia mídia (imagem/vídeo/documento) pelo número conectado. Aceita data URL
 * (base64) — o comum aqui — ou uma URL http pública. Extrai o mimetype/base64.
 */
/**
 * Separa uma data URL em mime + base64. O mime do navegador pode vir com
 * parâmetros ("audio/webm;codecs=opus"), então o corte é no ";base64," — não
 * no primeiro ";" (isso mandava o arquivo malformado e o WhatsApp recusava).
 */
export function splitDataUrl(
  v: string
): { mimetype: string | null; base64: string } | null {
  const m = v.match(/^data:([^,]*?);base64,([\s\S]*)$/);
  if (!m) return null;
  return { mimetype: m[1] ? m[1].split(";")[0] : null, base64: m[2] };
}

export async function evoSendMedia(
  instance: string,
  number: string,
  kind: "image" | "video" | "document",
  dataUrlOrLink: string,
  fileName?: string,
  caption?: string
) {
  const parts = splitDataUrl(dataUrlOrLink);
  const mimetype = parts?.mimetype ?? undefined;
  const media = parts ? parts.base64 : dataUrlOrLink; // base64 puro ou link http
  return evo<{ key?: { id?: string } }>(
    "POST",
    `/message/sendMedia/${instance}`,
    {
      number,
      mediatype: kind,
      ...(mimetype ? { mimetype } : {}),
      ...(fileName ? { fileName } : {}),
      ...(caption ? { caption } : {}),
      media,
    },
    EVO_MEDIA_TIMEOUT_MS,
    true // RN-048
  );
}

/**
 * Envia uma FIGURINHA (RN-119). A rota `sendSticker` do servidor recebe a
 * imagem em base64 e a manda como figurinha de verdade (conferido no
 * código-fonte do Evolution: `POST /message/sendSticker/{instância}`,
 * corpo `{ number, sticker }`; WebP animado continua animado).
 */
export async function evoSendSticker(instance: string, number: string, dataUrlOrLink: string) {
  const sticker = splitDataUrl(dataUrlOrLink)?.base64 ?? dataUrlOrLink;
  return evo<{ key?: { id?: string } }>(
    "POST",
    `/message/sendSticker/${instance}`,
    // o arquivo da coleção JÁ é WebP conferido: sem isto o servidor o
    // reconverte e a figurinha animada chega parada (achado da revisão)
    { number, sticker, notConvertSticker: true },
    EVO_MEDIA_TIMEOUT_MS,
    true // RN-048
  );
}

/**
 * Envia áudio de voz (PTT) pelo número conectado (data URL base64 ou link).
 * `encoding: true` faz o servidor converter para o formato de voz do WhatsApp
 * (ogg/opus) — o navegador grava em webm, que o WhatsApp recusa sem conversão.
 */
export async function evoSendAudio(
  instance: string,
  number: string,
  dataUrlOrLink: string
) {
  const audio = splitDataUrl(dataUrlOrLink)?.base64 ?? dataUrlOrLink;
  return evo<{ key?: { id?: string } }>(
    "POST",
    `/message/sendWhatsAppAudio/${instance}`,
    { number, audio, encoding: true },
    EVO_MEDIA_TIMEOUT_MS,
    true // RN-048
  );
}

/**
 * Baixa a mídia de uma mensagem recebida (foto, áudio, vídeo, arquivo) em
 * base64 — o webhook só avisa que a mídia existe; o arquivo vem por aqui.
 */
export async function evoGetMediaBase64(
  instance: string,
  messageId: string,
  timeoutMs?: number
) {
  return evo<{ base64?: string; mimetype?: string; fileName?: string }>(
    "POST",
    `/chat/getBase64FromMediaMessage/${instance}`,
    { message: { key: { id: messageId } }, convertToMp4: false },
    // O TETO TEM QUE CABER NA VIDA DE QUEM CHAMOU (RN-028). O padrão de 45s
    // era MAIOR que o tempo máximo do webhook (30s): um arquivo lento matava
    // a execução e levava junto as mensagens ainda não gravadas do lote.
    timeoutMs
  );
}

/** Desconecta e remove a instância (o número volta a ser só do celular). */
export async function evoLogout(instance: string, timeoutMs?: number) {
  await evo("DELETE", `/instance/logout/${instance}`, undefined, timeoutMs);
  return evo("DELETE", `/instance/delete/${instance}`, undefined, timeoutMs);
}

/** JID de contato (1:1) a partir de um telefone BR (assume 55 sem DDI). */
export function phoneToJid(phone: string): string {
  const num = (phone ?? "").replace(/\D/g, "");
  const full = num.length <= 11 ? `55${num}` : num;
  return `${full}@s.whatsapp.net`;
}

/**
 * Apaga a mensagem "para todos" (some do celular do cliente). O WhatsApp só
 * permite por um tempo limitado (~2 dias) após o envio.
 */
export async function evoDeleteForEveryone(
  instance: string,
  key: { id: string; remoteJid: string; fromMe: boolean }
) {
  return evo("DELETE", `/chat/deleteMessageForEveryone/${instance}`, key);
}

/**
 * BLOQUEIA (ou desbloqueia) UM CONTATO no WhatsApp da loja.
 *
 * É o bloqueio de verdade, o mesmo do aplicativo: depois dele o WhatsApp
 * para de entregar as mensagens daquela pessoa. Por isso o sistema só marca
 * a cliente como bloqueada DEPOIS que esta chamada dá certo — dizer
 * "bloqueada" na tela com as mensagens continuando a chegar seria pior do
 * que não ter o botão.
 */
export async function evoBlockContact(
  instance: string,
  number: string,
  status: "block" | "unblock"
) {
  return evo<{ status?: string }>(
    "POST",
    `/message/updateBlockStatus/${instance}`,
    { number: number.replace(/\D/g, ""), status },
    EVO_LEITURA_TIMEOUT_MS
  );
}

/**
 * REAGE A UMA MENSAGEM com um emoji — o mesmo gesto do aplicativo.
 *
 * `reaction` vazio REMOVE a reação (é assim que o WhatsApp desfaz; não existe
 * um "apagar reação" separado). A `key` aponta a mensagem alvo: `fromMe` diz
 * de que lado ela está, e sem isso o WhatsApp não acha a mensagem.
 */
export async function evoSendReaction(
  instance: string,
  key: { id: string; remoteJid: string; fromMe: boolean },
  reaction: string
) {
  return evo<{ key?: { id?: string } }>("POST", `/message/sendReaction/${instance}`, {
    key,
    reaction,
  });
}

/**
 * Edita o texto de uma mensagem já enviada. O WhatsApp só permite editar até
 * ~15 minutos após o envio (regra da Meta).
 */
export async function evoEditMessage(
  instance: string,
  number: string,
  key: { id: string; remoteJid: string; fromMe: boolean },
  text: string
) {
  return evo<{ key?: { id?: string } }>("POST", `/chat/updateMessage/${instance}`, {
    number,
    key,
    text,
  });
}

/**
 * Lê as mensagens que o servidor já tem guardadas da instância (o WhatsApp
 * sincroniza um lote recente ao conectar — igual ao WhatsApp Web). Usado para
 * importar o histórico recente sem pedir sincronização "a mais" (baixo risco).
 */
export async function evoFindMessages(
  instance: string,
  opts?: { remoteJid?: string; id?: string; page?: number; offset?: number }
) {
  // Buscar UMA mensagem pelo id é o caminho da edição criptografada: o texto
  // novo não vem no aviso, mas o servidor tem a mensagem já atualizada.
  const where = opts?.id
    ? { key: { id: opts.id } }
    : opts?.remoteJid
      ? // versões novas do servidor exigem a conversa no filtro para devolver
        // mensagens; sem `remoteJid` a leitura "geral" costuma vir vazia
        { key: { remoteJid: opts.remoteJid } }
      : {};
  return evo<unknown>(
    "POST",
    `/chat/findMessages/${instance}`,
    { where, page: opts?.page ?? 1, offset: opts?.id ? 5 : (opts?.offset ?? 500) },
    opts?.id ? EVO_BUSCA_RAPIDA_MS : EVO_LEITURA_TIMEOUT_MS
  );
}

/** Lista as conversas que o servidor tem guardadas (para ler uma a uma). */
export async function evoFindChats(instance: string) {
  return evo<unknown>("POST", `/chat/findChats/${instance}`, {}, EVO_LEITURA_TIMEOUT_MS);
}

/**
 * TODOS os contatos que o servidor conhece — vem com a foto de perfil junto.
 *
 * É a chamada barata: UMA consulta traz a agenda inteira com as fotos, em vez
 * de uma consulta por cliente. O que faltar aqui (contato que o servidor
 * ainda não viu) é buscado um a um, com parcimônia.
 */
export async function evoFindContacts(instance: string) {
  return evo<unknown>("POST", `/chat/findContacts/${instance}`, {}, EVO_LEITURA_TIMEOUT_MS);
}

/** Foto de perfil de UM número (usada só para preencher o que faltou). */
export async function evoProfilePicture(instance: string, number: string) {
  return evo<{ profilePictureUrl?: string | null }>(
    "POST",
    `/chat/fetchProfilePictureUrl/${instance}`,
    { number },
    EVO_LEITURA_TIMEOUT_MS
  );
}

/** Extrai o telefone (dígitos) de um JID "5511999999999@s.whatsapp.net" (a régua mora em `lid.ts`). */
export function jidToPhone(jid: string): string | null {
  return telefoneDoJid(jid);
}
