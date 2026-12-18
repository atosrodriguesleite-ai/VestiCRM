/**
 * A INSCRIÇÃO DE PUSH DESTE APARELHO, MANTIDA EM DIA (RN-118).
 *
 * Relato do dono (17/12/2026): "fiz vendas e não caiu notificação". A tela de
 * Configurações dizia "ativadas neste aparelho" olhando SÓ o aparelho; o
 * servidor podia já ter apagado a inscrição (o serviço de push respondeu que
 * ela morreu) e ninguém voltava para gravá-la de novo. Aqui o aparelho que
 * já tem a permissão confere a inscrição e a regrava no servidor, de carona
 * em todo carregamento da área logada (com freio).
 *
 * Roda SÓ no navegador. Nunca lança: notificação é ganho, não pode quebrar tela.
 */

export const CHAVE_DA_CONFERENCIA = "push:conferida-em";
/** de quanto em quanto tempo o aparelho regrava a inscrição no servidor */
export const MS_ENTRE_CONFERENCIAS = 6 * 60 * 60 * 1000;

export type SituacaoDoAparelho =
  /** inscrito aqui E gravado no servidor agora */
  | "em-dia"
  /** sem permissão concedida, ou nunca ligou: nada a fazer sozinho */
  | "desligado"
  /** o aparelho não tem push (navegador antigo, iPhone fora do app instalado) */
  | "sem-suporte"
  /** o servidor está sem as chaves de push */
  | "servidor-sem-chave"
  /** tentou e não conseguiu (sem rede, sessão vencida, recusa do aparelho) */
  | "falhou";

export function chaveEmBytes(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

/** A inscrição foi feita com a chave que o servidor usa HOJE? (chave trocada = todo envio recusado) */
export function mesmaChave(daInscricao: ArrayBuffer | null | undefined, doServidor: Uint8Array): boolean {
  if (!daInscricao) return true; // o aparelho não informa: não dá para dizer que é outra
  const a = new Uint8Array(daInscricao);
  if (a.length !== doServidor.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== doServidor[i]) return false;
  return true;
}

/** Já passou o tempo de conferir de novo? (carimbo torto ou no futuro = confere) */
export function horaDeConferir(carimbo: string | null, agora: number): boolean {
  const t = Number(carimbo);
  if (!carimbo || !Number.isFinite(t) || t > agora) return true;
  return agora - t >= MS_ENTRE_CONFERENCIAS;
}

/**
 * Confere e regrava a inscrição deste aparelho. Só age em quem JÁ deu a
 * permissão (nunca pede permissão sozinho) E já tem inscrição no aparelho:
 * sem inscrição, a pessoa pode ter tocado em "Desativar", e reinscrever
 * sozinho desfaria a escolha dela (achado da revisão). A feita com outra
 * chave é refeita; a que existe é regravada no servidor, que NÃO troca o
 * dono dela (`manter`): quem troca de dono é o toque em "Ativar".
 */
export async function manterInscricaoEmDia(opcoes: { forcar?: boolean } = {}): Promise<SituacaoDoAparelho> {
  try {
    if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
      return "sem-suporte";
    if (Notification.permission !== "granted") return "desligado";
    if (!opcoes.forcar) {
      let carimbo: string | null = null;
      try {
        carimbo = localStorage.getItem(CHAVE_DA_CONFERENCIA);
      } catch {
        /* sem armazenamento: confere sempre */
      }
      if (!horaDeConferir(carimbo, Date.now())) return "em-dia";
    }
    const resChave = await fetch("/api/push/vapid");
    if (resChave.status === 503) return "servidor-sem-chave";
    if (!resChave.ok) return "falhou";
    const { key } = (await resChave.json()) as { key: string };
    const chave = chaveEmBytes(key);

    const reg = await navigator.serviceWorker.register("/sw.js");
    let sub = await reg.pushManager.getSubscription();
    if (sub && !mesmaChave(sub.options?.applicationServerKey, chave)) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    else if (!sub) return "desligado";
    if (!sub) {
      // chave antiga: refaz. Recusou (o iPhone exige toque)? O aparelho ficou
      // SEM inscrição, e a tela tem que mostrar "Ativar", não "ativadas".
      try {
        await navigator.serviceWorker.ready;
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chave as BufferSource });
      } catch {
        return "desligado";
      }
    }
    const json = sub.toJSON();
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, manter: true }),
    });
    if (!res.ok) return "falhou";
    // a inscrição deste aparelho é de OUTRA pessoa (aparelho dividido, ou o
    // Super Admin acessando como loja): fica como está, e aqui é "desligado"
    const dito = (await res.json().catch(() => ({}))) as { mantida?: boolean };
    if (dito.mantida === false) return "desligado";
    try {
      localStorage.setItem(CHAVE_DA_CONFERENCIA, String(Date.now()));
    } catch {
      /* segue sem o freio */
    }
    return "em-dia";
  } catch {
    return "falhou";
  }
}

export type ResultadoDoTeste = { configurado: boolean; inscricoes: number; enviadas: number; mortas: number; falhas: number; motivo?: string | null };

/** A frase do botão "Enviar notificação de teste": diz o que houve e o que fazer. */
export function fraseDoTeste(r: ResultadoDoTeste): { ok: boolean; texto: string } {
  if (!r.configurado) return { ok: false, texto: "O servidor está sem as chaves de notificação. Fale com o suporte do AtacadoPro." };
  if (r.inscricoes === 0) return { ok: false, texto: "Nenhum aparelho seu está inscrito. Desative e ative as notificações aqui de novo." };
  if (r.enviadas > 0) {
    const resto = r.mortas + r.falhas;
    return {
      ok: true,
      texto: `Teste enviado para ${r.enviadas} ${r.enviadas === 1 ? "aparelho" : "aparelhos"}. Se não aparecer em alguns segundos, confira se as notificações do app estão liberadas nos ajustes do celular (e o modo Foco ou Não Perturbe).${resto > 0 ? ` ${resto === 1 ? "Outro aparelho seu não recebeu" : `Outros ${resto} aparelhos seus não receberam`}.` : ""}`,
    };
  }
  if (r.mortas > 0 && r.falhas === 0)
    return { ok: false, texto: "A inscrição deste aparelho tinha vencido. Desative e ative as notificações aqui de novo." };
  return { ok: false, texto: `O serviço de notificações recusou o envio${r.motivo ? ` (${r.motivo})` : ""}. Desative e ative as notificações; se continuar, mande este aviso para o suporte.` };
}
