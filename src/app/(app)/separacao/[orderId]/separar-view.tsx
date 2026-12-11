"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, Hand, Loader2, Minus, Plus, ScanBarcode, Scissors, User, X } from "lucide-react";
import { Card } from "@/components/ui";
import { timeShort } from "@/lib/format";
import {
  acaoDoClique,
  aplicarBipe,
  avaliarBipe,
  declararFalta,
  definirNaMao,
  marcarNaMao,
  passarParaProducao,
  podeConcluir,
  resolvidas,
  resumoDaSeparacao,
  semDestino,
  type ItemDaSeparacao,
  type ResultadoDoBipe,
} from "@/lib/etiquetas/separacao-regra";

type Estado = {
  orderId: string;
  numero: string;
  cliente: string;
  itens: ItemDaSeparacao[];
  quem: { id: string | null; nome: string; desde: string } | null;
  jaSeparadoEm: string | null;
  semCodigo: { rotulo: string; quantidade: number }[];
};

type Aviso = { tom: "ok" | "erro"; texto: string; em: number };

/**
 * Som curto pelo WebAudio: a pessoa está olhando para a arara, não para a
 * tela — o "bip" agudo confirma, o grave repetido recusa. Sem som (aba
 * sem permissão, navegador antigo) nada quebra: a cor da tela já diz.
 */
function tocar(aceito: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notas = aceito ? [[880, 0, 0.09]] : [[220, 0, 0.14], [220, 0.2, 0.14]];
    for (const [freq, inicio, dur] of notas) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "square";
      o.frequency.value = freq;
      g.gain.value = 0.08;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + inicio);
      o.stop(ctx.currentTime + inicio + dur);
    }
    setTimeout(() => void ctx.close(), 600);
  } catch {
    /* sem som */
  }
}

/**
 * A TELA DO BIPE (RN-060). O leitor de código de barras é um teclado: digita
 * o código e aperta Enter. O campo fica sempre com o foco; cada Enter passa
 * pela MESMA regra do servidor (`avaliarBipe`) na hora — verde e bip agudo
 * aceita, vermelho e bip grave recusa (peça errada ou a mais) — e o bipe
 * aceito vai para o servidor em segundo plano (a segunda tranca — e a
 * contagem DELE é a que vale na conclusão: bipe que não chegou é mandado
 * de novo antes de concluir, nunca contado no escuro). Concluir só libera
 * com toda linha fechada: bipada, conferida na mão ou declarada em FALTA.
 *
 * SEM LEITOR (pedido do dono, 10/12/2026): tocar na peça fecha o que falta
 * daquela linha como "conferida na mão" (o círculo fica verde); tocar de
 * novo desmarca. O clique vai para o servidor pela MESMA fila dos bipes
 * (em ordem), e é ele quem grava a quantidade. Fica DITO na linha, no
 * contador e no histórico o que foi na mão — o clique não confere a peça.
 */
export function SepararView({ inicial, meuId }: { inicial: Estado; meuId: string }) {
  const [itens, setItensEstado] = useState<ItemDaSeparacao[]>(inicial.itens);
  /** a lista de AGORA, fora do ciclo de render: dois Enter do leitor no mesmo
   *  instante eram avaliados sobre a mesma lista velha e os dois saíam para o
   *  servidor (achado da revisão) */
  const itensRef = useRef<ItemDaSeparacao[]>(inicial.itens);
  const setItens = useCallback((novos: ItemDaSeparacao[]) => {
    itensRef.current = novos;
    setItensEstado(novos);
  }, []);
  /** quem está separando e o carimbo — atualizados ao bipar e ao recarregar (banner nunca fica velho) */
  const [quem, setQuem] = useState(inicial.quem);
  const [jaSeparadoEm, setJaSeparadoEm] = useState(inicial.jaSeparadoEm);
  /** concluída em OUTRA tela enquanto esta estava aberta */
  const [encerradaFora, setEncerradaFora] = useState(false);
  const [entrada, setEntrada] = useState("");
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [ultimo, setUltimo] = useState<{ indice: number; aceito: boolean } | null>(null);
  const [faltaDe, setFaltaDe] = useState<{ variantId: string; valor: string } | null>(null);
  const [concluindo, setConcluindo] = useState(false);
  type Proximo = { id: string; numero: string; cliente: string } | null;
  const [concluido, setConcluido] = useState<{ faltas: number; pecas: number; naMao: number; proximo: Proximo } | null>(null);
  const router = useRouter();
  /**
   * MODO BANCADA (pedido do dono, 19/09/2026): ao concluir, o próximo pedido
   * da fila abre sozinho depois de uma contagem curta — quem separa 40
   * pedidos por dia não volta para a lista a cada um. Preferência do
   * aparelho (localStorage): a bancada liga uma vez e fica.
   */
  const [bancada, setBancada] = useState(false);
  const [contagem, setContagem] = useState<number | null>(null);
  useEffect(() => {
    try {
      setBancada(localStorage.getItem("separacao:bancada") === "1");
    } catch {
      /* sem storage */
    }
  }, []);
  function alternarBancada() {
    const novo = !bancada;
    setBancada(novo);
    try {
      localStorage.setItem("separacao:bancada", novo ? "1" : "0");
    } catch {
      /* sem storage */
    }
  }
  // a contagem só CONTA; quem navega é o efeito de baixo, uma vez, quando
  // ela chega a zero (navegar de dentro do updater rodava em dobro no
  // StrictMode — achado da revisão). Cancelar zera para null e para o relógio.
  useEffect(() => {
    if (!concluido?.proximo || !bancada) return;
    setContagem(3);
  }, [concluido, bancada]);
  useEffect(() => {
    if (contagem == null || contagem <= 0) return;
    const t = setTimeout(() => setContagem((c) => (c == null ? c : c - 1)), 1000);
    return () => clearTimeout(t);
  }, [contagem]);
  useEffect(() => {
    if (contagem === 0 && concluido?.proximo) router.push(`/separacao/${concluido.proximo.id}`);
  }, [contagem, concluido, router]);
  const [erroServidor, setErroServidor] = useState("");
  const campo = useRef<HTMLInputElement>(null);
  const fila = useRef<Promise<void>>(Promise.resolve());
  /** bipes aceitos aqui que o servidor ainda NÃO confirmou (sem conexão): concluir tenta de novo antes */
  const naoEnviados = useRef<string[]>([]);
  /** conferidas na mão que o SERVIDOR confirmou, por linha — para onde a tela volta quando ele recusa */
  const naMaoNoServidor = useRef(new Map(inicial.itens.map((i) => [i.variantId, i.naMao ?? 0])));
  /** pedidos de "na mão" ainda na fila, por linha */
  const emVoo = useRef(new Map<string, number>());
  // SAIU DA TELA COM GRAVAÇÃO AINDA A CAMINHO (tocou e voltou para a fila na
  // hora): a fila da Separação foi pedida antes de o servidor gravar e
  // mostraria o número velho. Quando a gravação termina, a fila é pedida de novo.
  useEffect(() => {
    return () => {
      const f = fila.current;
      let pronta = false;
      void f.then(() => { pronta = true; }, () => { pronta = true; });
      setTimeout(() => {
        if (!pronta) void f.then(() => router.refresh(), () => router.refresh());
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pendentes, setPendentes] = useState(0);

  const resumo = resumoDaSeparacao(itens);
  const semCodigo = inicial.semCodigo.reduce((t, x) => t + x.quantidade, 0);
  const pode = podeConcluir(itens, semCodigo);
  const naMao = itens.length === 0 && semCodigo > 0;
  const deOutro = !!quem && !!quem.id && quem.id !== meuId;

  // o foco volta para o campo do leitor sempre que a pessoa clica fora de
  // outro campo — senão o bipe cai no vazio e ninguém percebe
  useEffect(() => {
    const focar = (e: MouseEvent) => {
      const alvo = e.target as HTMLElement | null;
      if (alvo?.closest("input, textarea, button, a, select")) return;
      campo.current?.focus();
    };
    document.addEventListener("click", focar);
    campo.current?.focus();
    return () => document.removeEventListener("click", focar);
  }, []);

  /**
   * RECARREGA a separação do servidor (a contagem de lá é a que vale): a
   * lista em tela é estado local, então `router.refresh()` sozinho não
   * a atualizaria — a pessoa seguiria vendo 2/2 numa linha que o servidor
   * tem 1/2 (achado da revisão).
   */
  const recarregar = useCallback(async () => {
    try {
      const r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}`);
      const d = (await r.json().catch(() => null)) as (Estado & { error?: string }) | null;
      if (!r.ok || !d) {
        setErroServidor(d?.error ?? "Este pedido não está mais na fila.");
        return;
      }
      // carimbo diferente do que esta tela carregou: outra tela concluiu —
      // esta não pode seguir bipando por cima como se fosse do zero
      if (d.jaSeparadoEm !== inicial.jaSeparadoEm) {
        setEncerradaFora(true);
        return;
      }
      setItens(d.itens);
      // o que o servidor tem AGORA é para onde uma marcação recusada volta
      naMaoNoServidor.current = new Map(d.itens.map((i) => [i.variantId, i.naMao ?? 0]));
      setQuem(d.quem);
      setJaSeparadoEm(d.jaSeparadoEm);
      setUltimo(null);
    } catch {
      setErroServidor("Sem conexão para atualizar a tela.");
    }
  }, [inicial.orderId, inicial.jaSeparadoEm, setItens]);

  /** Manda UM bipe ao servidor; devolve false quando não chegou (sem conexão). */
  const postarBipe = useCallback(
    async (codigo: string): Promise<boolean> => {
      let r: Response;
      try {
        r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}/bipe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ codigo, carimbo: inicial.jaSeparadoEm }),
        });
      } catch {
        return false;
      }
      const d = (await r.json().catch(() => null)) as (ResultadoDoBipe & { error?: string; motivo?: string | null }) | null;
      if (!r.ok) {
        // outra tela concluiu este pedido: nada daqui vale mais
        if (d?.motivo === "concluida-fora") {
          setEncerradaFora(true);
          return true;
        }
        // pedido saiu da fila (cancelado no meio)
        setErroServidor(d?.error ?? "O servidor não registrou o bipe.");
        void recarregar();
        return true;
      }
      // o servidor recusou o que a tela aceitou (outra pessoa bipou a mesma
      // linha em outra tela, ou o pedido mudou): a contagem de lá é a que vale
      if (d && !d.aceito) {
        setErroServidor(`${d.frase} A contagem foi atualizada com a do servidor.`);
        void recarregar();
      }
      return true;
    },
    [inicial.orderId, inicial.jaSeparadoEm, recarregar]
  );

  /** Manda o bipe em ordem, em segundo plano; o que não chegou fica guardado para tentar de novo. */
  const enviarBipe = useCallback(
    (codigo: string) => {
      fila.current = fila.current.then(async () => {
        const chegou = await postarBipe(codigo);
        if (!chegou) {
          naoEnviados.current.push(codigo);
          setPendentes(naoEnviados.current.length);
          setErroServidor("Sem conexão: o bipe ficou só nesta tela. Concluir tenta mandar de novo.");
        }
      });
    },
    [postarBipe]
  );

  function bipar(texto: string) {
    const codigo = texto.trim();
    if (!codigo) return;
    // avaliado UMA vez, sobre a lista de agora; só o que foi aplicado aqui vai ao servidor
    const r = avaliarBipe(itensRef.current, codigo);
    tocar(r.aceito);
    setUltimo(r.indice != null ? { indice: r.indice, aceito: r.aceito } : null);
    if (r.aceito) {
      setItens(aplicarBipe(itensRef.current, r));
      // quem bipa assume: o banner "Fulana começou" sai daqui
      setQuem((q) => (q && q.id === meuId ? q : { id: meuId, nome: "você", desde: new Date().toISOString() }));
      setAviso({ tom: "ok", texto: `✓ ${r.item.rotulo} ${r.item.detalhe} (${r.item.bipada}/${r.item.pedida})`, em: Date.now() });
      enviarBipe(codigo);
    } else {
      setAviso({ tom: "erro", texto: r.frase, em: Date.now() });
    }
    setEntrada("");
  }

  /**
   * O CLIQUE NA PEÇA (sem leitor): marca o que falta da linha como conferido
   * na mão, ou desmarca. A tela responde na hora; o servidor grava em ordem,
   * na fila dos bipes. Se não chegou lá, a tela DESFAZ e diz — marcação que
   * só existe aqui faria o concluir ser recusado sem a pessoa entender.
   */
  function alternarNaMao(variantId: string) {
    const linha = itensRef.current.find((i) => i.variantId === variantId);
    const acao = linha ? acaoDoClique(linha) : null;
    if (!linha || !acao) return;
    // O TOQUE QUE CONSOME A PRODUÇÃO PEDE CONFIRMAÇÃO: na linha que só espera
    // a produção ele quer dizer "chegou" — um esbarrão no celular tirava a
    // peça da lista da confecção sem ninguém ver (achado da revisão)
    const naProducao = linha.producao ?? 0;
    if (acao === "marcar" && naProducao > 0 && semDestino(linha) === 0) {
      const nome = `${linha.rotulo} ${linha.detalhe}`.trim();
      if (!window.confirm(`${nome}: ${naProducao === 1 ? "a peça que estava" : `as ${naProducao} peças que estavam`} na produção ${naProducao === 1 ? "chegou" : "chegaram"}?\n\nConfirmar marca como conferida e tira da lista da produção.`)) return;
    }
    // quantas o toque fecha é a regra quem diz (com peça na produção, só as sem destino)
    const alvo = marcarNaMao(itensRef.current, variantId, acao === "marcar").find((i) => i.variantId === variantId)?.naMao ?? 0;
    mudarNaMao(variantId, alvo, acao === "marcar" && (linha.producao ?? 0) === 0);
  }

  /**
   * QUANTAS da linha foram conferidas na mão: o toque na peça pede "todas"
   * ou "nenhuma"; o − e o + pedem uma a mais ou a menos ("preciso de 8 e só
   * tenho 4"). Vai o número ABSOLUTO, em ordem, na fila dos bipes (toques
   * seguidos na mesma linha viram uma ida só); quando o último volta, a tela
   * fica com o que o SERVIDOR confirmou — o que ele recusou some daqui, com
   * a frase.
   */
  function mudarNaMao(variantId: string, pedido: number, linhaInteira?: boolean) {
    const indice = itensRef.current.findIndex((i) => i.variantId === variantId);
    const linha = itensRef.current[indice];
    if (!linha || concluindo) return;
    const antes = linha.naMao ?? 0;
    const novos = definirNaMao(itensRef.current, variantId, pedido);
    const quantidade = novos[indice].naMao ?? 0;
    if (quantidade === antes) return;
    // O FOCO SAI DO BOTÃO: o leitor é um teclado, e o Enter dele ATIVARIA o
    // botão em foco — o bipe seguinte desmarcava esta linha sem contar a
    // peça (achado da revisão). No computador volta para o campo do leitor;
    // no toque só solta (focar o campo subiria o teclado a cada peça).
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches) campo.current?.focus();
    else (document.activeElement as HTMLElement | null)?.blur?.();
    const subiu = quantidade > antes;
    setItens(novos);
    setUltimo(subiu ? { indice, aceito: true } : null);
    setQuem((q) => (q && q.id === meuId ? q : { id: meuId, nome: "você", desde: new Date().toISOString() }));
    const nome = `${linha.rotulo} ${linha.detalhe}`.trim();
    if (subiu) tocar(true);
    const meuAviso: Aviso = {
      tom: "ok",
      texto: quantidade > 0 ? `✓ ${nome}: ${quantidade} conferida${quantidade === 1 ? "" : "s"} na mão` : `${nome} desmarcada`,
      em: Date.now(),
    };
    setAviso(meuAviso);
    emVoo.current.set(variantId, (emVoo.current.get(variantId) ?? 0) + 1);
    fila.current = fila.current.then(async () => {
      const restam = (emVoo.current.get(variantId) ?? 1) - 1;
      emVoo.current.set(variantId, restam);
      // O NÚMERO É ABSOLUTO: com um toque mais novo desta linha já na fila,
      // este não precisa ir — 17 toques no + são uma ou duas idas ao
      // servidor, não 17 (achado da revisão)
      if (restam > 0) return;
      let erro = "";
      let fora = false;
      let cortou = false;
      // bipe que ficou sem conexão vai ANTES: senão o servidor fecharia a
      // linha inteira "na mão" e recusaria esses bipes depois, e o histórico
      // diria "na mão" para peça que o leitor conferiu (achado da revisão)
      const retentar = naoEnviados.current;
      naoEnviados.current = [];
      for (const codigo of retentar) {
        if (!(await postarBipe(codigo))) naoEnviados.current.push(codigo);
      }
      setPendentes(naoEnviados.current.length);
      if (naoEnviados.current.length > 0) erro = "Sem conexão: há bipe(s) que ainda não chegaram ao servidor, e a marcação não foi registrada. Toque de novo quando a conexão voltar.";
      else try {
        const r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}/na-mao`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // `marcar` só acompanha o toque na linha inteira: o servidor de
          // antes do − e + (os minutos do deploy) só entende ele
          body: JSON.stringify({ variantId, quantidade, ...(linhaInteira ? { marcar: true } : {}), carimbo: inicial.jaSeparadoEm }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok) {
          if (d?.motivo === "concluida-fora") fora = true;
          else erro = d?.error ?? "O servidor não registrou a marcação.";
        } else {
          // o que o servidor GRAVOU (ele corta no que sobra da linha)
          const gravado = typeof d?.item?.naMao === "number" ? d.item.naMao : quantidade;
          naMaoNoServidor.current.set(variantId, gravado);
          cortou = gravado !== quantidade;
        }
      } catch {
        erro = "Sem conexão: a marcação não foi registrada. Toque de novo quando a conexão voltar.";
      }
      if (fora) {
        setEncerradaFora(true);
        return;
      }
      // só o ÚLTIMO toque da linha acerta a tela (os anteriores nem foram):
      // ela fica com o que o servidor confirmou
      if ((emVoo.current.get(variantId) ?? 0) === 0) {
        const confirmado = naMaoNoServidor.current.get(variantId) ?? 0;
        const atual = itensRef.current.find((i) => i.variantId === variantId)?.naMao ?? 0;
        if (atual !== confirmado) setItens(definirNaMao(itensRef.current, variantId, confirmado));
      }
      // O SERVIDOR GRAVOU OUTRO NÚMERO: a linha lá não é a que esta tela vê
      // (outra pessoa bipou ou marcou a mesma peça em outra tela). Sem reler,
      // a linha ficava aberta aqui para sempre com o servidor já fechado
      // (achado da revisão). Vai para o FIM da fila: o que foi feito depois
      // deste toque chega ao servidor antes da releitura.
      if (cortou) {
        setErroServidor("Essa peça já tinha conferência em outra tela. A contagem foi atualizada com a do servidor.");
        fila.current = fila.current.then(() => recarregar());
      }
      if (erro) {
        setUltimo(null);
        // só o aviso DESTA marcação sai: o de um bipe mais novo fica
        setAviso((a) => (a === meuAviso ? null : a));
        setErroServidor(erro);
      }
    });
  }

  /**
   * NÃO TEM NA ARARA — dois destinos (RN-116): "produção" (a confecção faz e
   * o pedido ESPERA) ou "sai sem ela" (a falta de sempre: o pacote sai
   * incompleto). A tela responde na hora; o servidor grava em ordem, na fila
   * dos bipes, e se recusar a tela relê a contagem dele.
   */
  async function salvarProducao() {
    if (!faltaDe) return;
    const variantId = faltaDe.variantId;
    const n = Math.max(0, Math.floor(Number(faltaDe.valor) || 0));
    await enviarProducao(variantId, n);
  }

  /**
   * TUDO O QUE FALTA, DE UMA VEZ (relato do dono, 11/12/2026: pedido com oito
   * linhas sem peça, e a opção de produção escondida atrás do link de cada
   * linha — ele não achou). Manda para a produção só o que está SEM destino
   * (o conferido, a falta e o que já está na produção ficam), linha a linha,
   * pela MESMA porta — o servidor corta e registra cada uma no histórico.
   */
  async function mandarTudoParaProducao() {
    const abertas = itensRef.current.filter((i) => semDestino(i) > 0);
    const total = abertas.reduce((s, i) => s + semDestino(i), 0);
    if (total === 0) return;
    if (!window.confirm(`Mandar para a produção as ${total} peça${total === 1 ? "" : "s"} que ainda não foram conferidas? O pedido fica esperando por elas.`)) return;
    for (const i of abertas) {
      const atual = itensRef.current.find((x) => x.variantId === i.variantId);
      if (!atual || semDestino(atual) === 0) continue;
      await enviarProducao(atual.variantId, (atual.producao ?? 0) + semDestino(atual));
    }
  }

  async function enviarProducao(variantId: string, n: number) {
    const novos = passarParaProducao(itensRef.current, variantId, n);
    setItens(novos);
    setFaltaDe(null);
    campo.current?.focus();
    const linha = novos.find((i) => i.variantId === variantId);
    const quantidade = linha?.producao ?? 0;
    if (linha) {
      setQuem((q) => (q && q.id === meuId ? q : { id: meuId, nome: "você", desde: new Date().toISOString() }));
      setAviso({
        tom: "ok",
        texto: quantidade > 0 ? `✂ ${linha.rotulo} ${linha.detalhe}: ${quantidade} para a produção — o pedido espera` : `${linha.rotulo} ${linha.detalhe}: tirada da produção`,
        em: Date.now(),
      });
    }
    fila.current = fila.current.then(async () => {
      let erro = "";
      try {
        const r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}/producao`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ variantId, quantidade, carimbo: inicial.jaSeparadoEm }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok) {
          if (d?.motivo === "concluida-fora") {
            setEncerradaFora(true);
            return;
          }
          erro = d?.error ?? "Não deu para passar a peça para a produção.";
        } else if ((d?.item?.producao ?? 0) !== quantidade) {
          // o servidor cortou: a linha lá não é a que esta tela via
          erro = "Essa peça já tinha conferência em outra tela.";
        }
      } catch {
        erro = "Sem conexão: a peça NÃO foi passada para a produção.";
      }
      if (erro) {
        setAviso(null);
        setErroServidor(`${erro} A contagem foi atualizada com a do servidor.`);
        await recarregar();
      }
    });
    await fila.current;
  }

  async function salvarFalta() {
    if (!faltaDe) return;
    const n = Math.max(0, Math.floor(Number(faltaDe.valor) || 0));
    const novos = declararFalta(itensRef.current, faltaDe.variantId, n);
    setItens(novos);
    setFaltaDe(null);
    campo.current?.focus();
    const linha = novos.find((i) => i.variantId === faltaDe.variantId);
    const corpo = { variantId: faltaDe.variantId, falta: linha?.falta ?? n, carimbo: inicial.jaSeparadoEm };
    // pela MESMA fila dos bipes e dos cliques, em ordem: por fora dela, o
    // clique "conferir na mão" feito logo depois chegava antes ao servidor,
    // fechava a linha inteira e a falta era cortada para zero — o pedido
    // saía como completo com peça faltando (achado da revisão)
    fila.current = fila.current.then(async () => {
      try {
        const r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}/falta`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(corpo),
        });
        if (!r.ok) {
          const d = await r.json().catch(() => null);
          if (d?.motivo === "concluida-fora") {
            setEncerradaFora(true);
            return;
          }
          setErroServidor(d?.error ?? "Não deu para registrar a falta. Recarregue a tela.");
        }
      } catch {
        setErroServidor("Sem conexão: a falta ficou só nesta tela. Concluir vai conferir tudo de novo.");
      }
    });
    await fila.current;
  }

  async function concluir() {
    if (!pode || concluindo) return;
    setConcluindo(true);
    setErroServidor("");
    try {
      await fila.current; // os bipes, cliques e faltas em voo chegam antes da conclusão
      // uma marcação que falhou no caminho foi desfeita na tela: a linha
      // reabriu, e a frase dela não pode ser trocada pela recusa do servidor
      if (!podeConcluir(itensRef.current, semCodigo)) return;
      // o que ficou sem conexão vai agora — a contagem que vale é a do servidor
      const retentar = naoEnviados.current;
      naoEnviados.current = [];
      for (const codigo of retentar) {
        if (!(await postarBipe(codigo))) naoEnviados.current.push(codigo);
      }
      setPendentes(naoEnviados.current.length);
      if (naoEnviados.current.length > 0) {
        setErroServidor(`${naoEnviados.current.length} bipe(s) ainda não chegaram ao servidor. Confira a conexão e tente concluir de novo.`);
        return;
      }
      const r = await fetch(`/api/etiquetas/separacao/${inicial.orderId}/concluir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          faltas: itensRef.current.map((i) => ({ variantId: i.variantId, falta: i.falta })),
          carimbo: inicial.jaSeparadoEm,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        if (d?.motivo === "concluida-fora") {
          setEncerradaFora(true);
          return;
        }
        setErroServidor(d?.error ?? "Não deu para concluir. Tente de novo.");
        void recarregar();
        return;
      }
      setConcluido({ faltas: d.faltas, pecas: d.pecas, naMao: d.naMao ?? 0, proximo: d.proximo ?? null });
    } catch {
      setErroServidor("Sem conexão. Tente de novo.");
    } finally {
      setConcluindo(false);
    }
  }

  if (encerradaFora) {
    return (
      <div className="max-w-xl mx-auto py-10 text-center">
        <CheckCircle2 className="size-14 mx-auto text-emerald-500" />
        <h1 className="text-xl font-bold mt-3">Pedido {inicial.numero} já foi concluído em outra tela</h1>
        <p className="text-sm text-gray-600 mt-1">Alguém da equipe concluiu esta separação enquanto esta tela estava aberta. Nada daqui foi registrado por cima.</p>
        <div className="flex flex-col sm:flex-row gap-2 justify-center mt-6">
          <Link href="/separacao" className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2.5">
            <ScanBarcode className="size-4" /> Voltar para a fila
          </Link>
          <Link href={`/pedidos/${inicial.orderId}`} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium px-4 py-2.5 hover:border-brand-300">
            Ver o pedido
          </Link>
        </div>
      </div>
    );
  }

  if (concluido) {
    return (
      <div className="max-w-xl mx-auto py-10 text-center">
        <CheckCircle2 className={`size-14 mx-auto ${concluido.faltas > 0 ? "text-amber-500" : "text-emerald-500"}`} />
        <h1 className="text-xl font-bold mt-3">Pedido {inicial.numero} separado</h1>
        <p className="text-sm text-gray-600 mt-1">
          {concluido.naMao === 0
            ? `${concluido.pecas} peça${concluido.pecas === 1 ? "" : "s"} bipada${concluido.pecas === 1 ? "" : "s"}`
            : concluido.pecas === 0
              ? `${concluido.naMao} peça${concluido.naMao === 1 ? "" : "s"} conferida${concluido.naMao === 1 ? "" : "s"} na mão`
              : `${concluido.pecas} bipada${concluido.pecas === 1 ? "" : "s"} e ${concluido.naMao} conferida${concluido.naMao === 1 ? "" : "s"} na mão`}{" "}
          para {inicial.cliente}.
          {concluido.faltas > 0 && (
            <>
              {" "}
              <b className="text-amber-700">{concluido.faltas} em falta</b> — a vendedora do pedido foi avisada no sino para combinar com a cliente.
            </>
          )}
        </p>
        <p className="text-xs text-gray-500 mt-2">O pedido passou para &ldquo;Separação&rdquo; e o histórico dele registra quem separou.</p>
        <div className="flex flex-col sm:flex-row gap-2 justify-center mt-6">
          {concluido.proximo ? (
            <Link
              href={`/separacao/${concluido.proximo.id}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2.5"
            >
              <ScanBarcode className="size-4" /> Próximo: {concluido.proximo.numero} · {concluido.proximo.cliente}
              {contagem != null && contagem > 0 && <span className="ml-1 text-white/80">({contagem}s)</span>}
            </Link>
          ) : (
            <Link href="/separacao" className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2.5">
              <ScanBarcode className="size-4" /> Voltar para a fila
            </Link>
          )}
          <Link href={`/pedidos/${inicial.orderId}`} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium px-4 py-2.5 hover:border-brand-300">
            Ver o pedido
          </Link>
        </div>
        {concluido.proximo && contagem != null && contagem > 0 && (
          <button type="button" onClick={() => setContagem(null)} className="mt-3 text-xs text-gray-500 hover:underline">
            Não abrir o próximo sozinho desta vez
          </button>
        )}
      </div>
    );
  }

  const fundo = aviso && Date.now() - aviso.em < 60_000 ? (aviso.tom === "ok" ? "bg-emerald-50 border-emerald-200" : "bg-rose-50 border-rose-300") : "bg-white border-gray-200";

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <Link href="/separacao" className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-brand-700">
            <ArrowLeft className="size-3.5" /> Fila de separação
          </Link>
          <h1 className="text-xl font-bold mt-1">
            Separar pedido {inicial.numero} <span className="text-gray-500 font-normal">· {inicial.cliente}</span>
          </h1>
        </div>
        <div className="text-right">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer mb-1 select-none" title="Ao concluir, abre o próximo pedido da fila sozinho">
            <input type="checkbox" checked={bancada} onChange={alternarBancada} className="accent-brand-600" />
            modo bancada
          </label>
          <div className="text-2xl font-bold tabular-nums">
            {resumo.bipadas + resumo.naMao}
            <span className="text-gray-400 text-base font-normal"> / {resumo.pedidas}</span>
          </div>
          <div className="text-xs text-gray-500">
            {resumo.naMao > 0 ? `peças conferidas · ${resumo.naMao} na mão` : "peças bipadas"}
            {resumo.faltas > 0 ? ` · ${resumo.faltas} em falta` : ""}
            {resumo.producao > 0 ? ` · ${resumo.producao} na produção` : ""}
          </div>
        </div>
      </div>

      {jaSeparadoEm && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-2.5 flex items-start gap-2">
          <AlertTriangle className="size-4 mt-0.5 shrink-0" />
          <span>Este pedido já foi separado em {timeShort(jaSeparadoEm)}. Separar de novo grava uma nova conferência no histórico.</span>
        </div>
      )}
      {resumo.producao > 0 && (
        <div className="rounded-xl border border-violet-200 bg-violet-50 text-violet-900 text-sm px-4 py-2.5 flex items-start gap-2">
          <Scissors className="size-4 mt-0.5 shrink-0" />
          <span>
            <b>
              {resumo.producao} peça{resumo.producao === 1 ? "" : "s"} na produção.
            </b>{" "}
            {resumo.soFaltaProducao
              ? "O resto está conferido: o pedido fica guardado, esperando. Quando a peça chegar, bipe ou toque nela e conclua."
              : "O pedido só conclui quando a produção entregar (aí bipe ou toque na peça) — ou se você mudar para “sai sem ela”."}
          </span>
        </div>
      )}
      {resumo.prontas > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 text-sm px-4 py-2.5 flex items-start gap-2">
          <Check className="size-4 mt-0.5 shrink-0" />
          <span>
            <b>
              {resumo.prontas} peça{resumo.prontas === 1 ? "" : "s"} já {resumo.prontas === 1 ? "voltou" : "voltaram"} da produção.
            </b>{" "}
            Bipe ou toque na peça para conferir — é a conferência que a tira da lista da produção.
          </span>
        </div>
      )}
      {deOutro && quem && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-2.5 flex items-start gap-2">
          <User className="size-4 mt-0.5 shrink-0" />
          <span>
            <b>{quem.nome}</b> começou esta separação às {timeShort(quem.desde)}. Ao bipar, você assume — e fica registrado no seu nome.
          </span>
        </div>
      )}
      {inicial.semCodigo.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-2.5 flex items-start gap-2">
          <AlertTriangle className="size-4 mt-0.5 shrink-0" />
          <span>
            Sem código de barras (peça sem cadastro ou apagada), confira na mão:{" "}
            {inicial.semCodigo.map((s) => `${s.quantidade}× ${s.rotulo}`).join("; ")}.
            {naMao && " Este pedido não tem peça para bipar — conferiu tudo, conclua."}
          </span>
        </div>
      )}
      {erroServidor && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm px-4 py-2.5 flex items-start gap-2">
          <AlertTriangle className="size-4 mt-0.5 shrink-0" />
          <span className="flex-1">{erroServidor}</span>
          <button type="button" onClick={() => setErroServidor("")} className="text-rose-500 hover:text-rose-700" aria-label="Fechar">
            <X className="size-4" />
          </button>
        </div>
      )}

      <Card className={`p-5 border-2 transition-colors ${fundo}`}>
        <label className="text-sm font-medium text-gray-700 flex items-center gap-2">
          <ScanBarcode className="size-4 text-brand-600" /> Bipe a peça
        </label>
        <input
          ref={campo}
          value={entrada}
          onChange={(e) => setEntrada(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              bipar(entrada);
            }
          }}
          inputMode="numeric"
          autoComplete="off"
          placeholder="Aponte o leitor para o código de barras da peça"
          className="mt-1 w-full rounded-xl border border-gray-300 px-4 py-3 text-lg tracking-wider outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10 bg-white"
        />
        <div className="mt-2 min-h-6 text-sm font-medium" aria-live="polite">
          {aviso ? (
            <span className={aviso.tom === "ok" ? "text-emerald-700" : "text-rose-700"}>{aviso.texto}</span>
          ) : (
            <span className="text-gray-500">Cada bipe confere na hora: verde entra, vermelho é peça errada ou peça a mais.</span>
          )}
        </div>
        {itens.length > 0 && (
          <p className="mt-1 text-xs text-gray-500 flex items-start gap-1.5">
            <Hand className="size-3.5 mt-0.5 shrink-0" />
            <span>Sem leitor? Toque na peça para marcar todas como conferidas (toque de novo para desmarcar). Tem só parte? Use o − e o + da linha e marque o resto em “não tem no estoque” — ali você escolhe se a peça vai para a produção (o pedido espera) ou se o pacote sai sem ela.</span>
          </p>
        )}
      </Card>

      <Card className="p-0 overflow-hidden">
        <ul className="divide-y divide-gray-100">
          {itens.map((i, k) => {
            const fechada = resolvidas(i) >= i.pedida;
            const naMaoDaLinha = i.naMao ?? 0;
            const naProducao = i.producao ?? 0;
            const acao = acaoDoClique(i);
            const destaque = ultimo?.indice === k ? (ultimo.aceito ? "bg-emerald-50" : "bg-rose-50") : "";
            return (
              <li key={i.variantId} className={`px-5 py-3 flex flex-wrap items-center gap-3 ${destaque} transition-colors`}>
                {(() => {
                  const miolo = (
                    <>
                      <div
                        className={`size-8 rounded-full flex items-center justify-center shrink-0 ${
                          fechada
                            ? i.falta > 0
                              ? "bg-amber-100 text-amber-700"
                              : "bg-emerald-100 text-emerald-700"
                            : naProducao > 0 && naProducao === i.pedida - resolvidas(i)
                              ? "bg-violet-100 text-violet-700"
                              : "bg-gray-100 text-gray-400"
                        }`}
                      >
                        {fechada ? (
                          i.falta > 0 ? <AlertTriangle className="size-4" /> : <Check className="size-4" />
                        ) : naProducao > 0 && naProducao === i.pedida - resolvidas(i) ? (
                          <Scissors className="size-4" />
                        ) : (
                          <span className="text-xs font-semibold">{i.pedida - resolvidas(i)}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">{i.rotulo}</div>
                        <div className="text-xs text-gray-500">
                          {i.detalhe}
                          {naMaoDaLinha > 0 && <span className="text-emerald-700"> · {naMaoDaLinha} conferida{naMaoDaLinha === 1 ? "" : "s"} na mão</span>}
                          {i.falta > 0 && <span className="text-amber-700"> · {i.falta} em falta</span>}
                          {naProducao > 0 && <span className="text-violet-700"> · {naProducao} na produção</span>}
                          {(i.pronta ?? 0) > 0 && (
                            <span className="text-emerald-700 font-medium">
                              {" "}
                              · {i.pronta === naProducao ? "já voltou pronta" : `${i.pronta} já ${i.pronta === 1 ? "voltou pronta" : "voltaram prontas"}`} — conferir
                            </span>
                          )}
                        </div>
                      </div>
                    </>
                  );
                  // linha já fechada só por bipe (ou por falta) não tem o que o clique mudar
                  if (!acao) return <div className="min-w-0 flex-1 flex items-center gap-3">{miolo}</div>;
                  return (
                    <button
                      type="button"
                      onClick={() => alternarNaMao(i.variantId)}
                      aria-pressed={acao === "desmarcar"}
                      title={acao === "marcar" ? "Marcar como conferida (sem leitor)" : "Desmarcar"}
                      className="min-w-0 flex-1 flex items-center gap-3 text-left rounded-lg -mx-2 px-2 py-1 hover:bg-gray-50 active:bg-gray-100 focus-visible:outline-2 focus-visible:outline-brand-500"
                    >
                      {miolo}
                    </button>
                  );
                })()}
                <div className="text-right shrink-0">
                  <div className="flex items-center justify-end gap-1.5">
                    {/* SÓ PARTE DA LINHA: − e + de uma em uma ("preciso de 8 e só tenho 4") */}
                    <button
                      type="button"
                      onClick={() => mudarNaMao(i.variantId, naMaoDaLinha - 1)}
                      disabled={naMaoDaLinha === 0}
                      aria-label={`Uma a menos conferida na mão: ${i.rotulo} ${i.detalhe}`}
                      className="size-8 rounded-full border border-gray-200 text-gray-600 flex items-center justify-center hover:bg-gray-50 active:bg-gray-100 disabled:opacity-30 disabled:pointer-events-none"
                    >
                      <Minus className="size-4" />
                    </button>
                    <div className="text-sm font-semibold tabular-nums min-w-[3.25rem] text-center">
                      {i.bipada + naMaoDaLinha}
                      <span className="text-gray-400 font-normal"> / {i.pedida}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => mudarNaMao(i.variantId, naMaoDaLinha + 1)}
                      disabled={fechada}
                      aria-label={`Uma a mais conferida na mão: ${i.rotulo} ${i.detalhe}`}
                      className="size-8 rounded-full border border-gray-200 text-gray-600 flex items-center justify-center hover:bg-gray-50 active:bg-gray-100 disabled:opacity-30 disabled:pointer-events-none"
                    >
                      <Plus className="size-4" />
                    </button>
                  </div>
                  {faltaDe?.variantId === i.variantId ? null : (
                    !fechada || i.falta > 0 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setFaltaDe({ variantId: i.variantId, // o campo abre com TUDO o que não tem no estoque (produção + falta): o botão escolhido diz para onde vai
                          valor: String(naProducao + i.falta > 0 ? naProducao + i.falta : i.pedida - i.bipada - naMaoDaLinha) })
                        }
                        title="Não tem a peça? Escolha: vai para a produção (o pedido espera) ou o pacote sai sem ela"
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium ${naProducao > 0 ? "border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100" : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"}`}
                      >
                        <Scissors className="size-3" aria-hidden />
                        {naProducao > 0 ? "mudar produção" : i.falta > 0 ? "mudar falta" : "não tem no estoque"}
                      </button>
                    ) : null
                  )}
                </div>
                {/* o editor ocupa a largura toda, EMBAIXO da linha: ao lado, espremia o nome da peça no celular */}
                {faltaDe?.variantId === i.variantId && (
                    <form
                      onSubmit={(e) => {
                        // Enter no campo NÃO escolhe por ninguém: produção e "sai sem ela" são decisões diferentes
                        e.preventDefault();
                      }}
                      className="basis-full flex items-center justify-end gap-1.5 flex-wrap rounded-xl bg-gray-50 px-3 py-2"
                    >
                      <span className="text-xs text-gray-600 mr-auto">Quantas não tem no estoque?</span>
                      <input
                        autoFocus
                        type="number"
                        min={0}
                        max={i.pedida - i.bipada - naMaoDaLinha}
                        value={faltaDe.valor}
                        onChange={(e) => setFaltaDe({ variantId: i.variantId, valor: e.target.value })}
                        className="w-16 rounded-lg border border-gray-300 px-2 py-1 text-sm text-right"
                        aria-label="Quantas não tem no estoque"
                      />
                      <button type="button" onClick={() => void salvarProducao()} title="A confecção vai fazer: o pedido espera a peça" className="rounded-lg bg-violet-700 text-white text-xs px-2 py-1">
                        vai para produção
                      </button>
                      <button type="button" onClick={() => void salvarFalta()} title="O pacote sai incompleto: a vendedora é avisada" className="rounded-lg bg-amber-600 text-white text-xs px-2 py-1">
                        sai sem ela
                      </button>
                      <button type="button" onClick={() => setFaltaDe(null)} className="text-xs text-gray-500 px-1">✕</button>
                    </form>
                )}
              </li>
            );
          })}
          {itens.length === 0 && (
            <li className="px-5 py-6 text-sm text-gray-500 text-center">
              {naMao ? "Nenhuma peça com código de barras: confira na mão e conclua." : "Este pedido não tem peça para conferir."}
            </li>
          )}
        </ul>
      </Card>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 justify-end">
        {!pode && itens.length > 0 && (
          <span className="text-xs text-gray-500">
            {resumo.soFaltaProducao
              ? `Esperando ${resumo.producao} peça${resumo.producao === 1 ? "" : "s"} da produção. Pode voltar para a fila: o pedido fica guardado em “Para produção”.`
              : `Faltam ${resumo.faltamBipar} peça${resumo.faltamBipar === 1 ? "" : "s"}. Bipe ou toque na peça para conferir, ou marque “não tem no estoque” na linha.`}
          </span>
        )}
        {!pode && !encerradaFora && resumo.faltamBipar - resumo.producao > 0 && (
          <button
            type="button"
            onClick={() => void mandarTudoParaProducao()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-800 text-sm font-semibold px-4 py-2.5 transition"
          >
            <Scissors className="size-4" />
            Mandar para a produção as {resumo.faltamBipar - resumo.producao} que faltam
          </button>
        )}
        {pendentes > 0 && <span className="text-xs text-rose-700">{pendentes} bipe(s) sem conexão — vão junto ao concluir.</span>}
        <button
          type="button"
          disabled={!pode || concluindo}
          onClick={() => void concluir()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold px-5 py-2.5 transition"
        >
          {concluindo ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
          {naMao ? "Concluir (conferido na mão)" : `Concluir separação${resumo.faltas > 0 ? ` (${resumo.faltas} em falta)` : ""}`}
        </button>
      </div>
    </div>
  );
}
