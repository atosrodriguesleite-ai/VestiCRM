/**
 * A PRODUÇÃO NA TV (RN-117) — regra pura, sem banco: o que a tela da parede
 * mostra e em que ordem. A produção NÃO usa o sistema (decisão do dono,
 * 11/12/2026): ela só olha esta tela, que se atualiza sozinha. Quem avisa
 * que a peça ficou pronta é a expedição, na tela de Separação.
 *
 * A TV não faz conta própria: as peças vêm da MESMA leitura da fila
 * (`producaoDoPedido`) e a urgência é a régua da expedição (RN-115: dias
 * úteis pago e parado, previsão de envio).
 *
 * Redesenho de 11/12/2026 (pedido do dono, com a referência dele): a lista
 * sai na ORDEM QUE POUPA TROCA NA MÁQUINA — mesma cor junta (não troca a
 * linha), dentro da cor o mesmo modelo junto (não troca o molde) —, com o
 * bloco que tem pressa na frente; o painel "Para ganhar tempo" diz os
 * agrupamentos; a tela ALERTA quando chega peça de um pedido; e cada pedido
 * vai com o NOME DA CLIENTE (a primeira versão levava só o número).
 */

import { compararTamanhos } from "../tamanhos";
import { diasEsperando, nivelDaEspera, situacaoDaPrevisao, type NivelDaEspera } from "./expedicao-regra";

export type PedidoNaTv = {
  id: string;
  numero: string;
  cliente: string;
  pagoEm: string | null;
  previsaoEnvio: string | null;
  producao: { pecas: { variantId: string; rotulo: string; detalhe: string; quantidade: number; pronta: number; desde: string | null }[] } | null;
};

export type PecaDaTv = {
  chave: string;
  modelo: string;
  cor: string;
  tamanho: string;
  /** quantas FALTA fazer (a que já voltou pronta não conta) */
  quantidade: number;
  pedidos: { numero: string; cliente: string; quantidade: number }[];
  /** o pedido que espera há mais tempo: dias úteis pago e parado */
  dias: number | null;
  nivel: NivelDaEspera;
  /** a previsão de envio mais apertada entre os pedidos: já venceu, é hoje, ou nada a dizer */
  sai: "vencida" | "hoje" | null;
  /** desde quando a peça está na lista (a mais antiga) */
  desde: string | null;
};

export type PlacarDaProducao = { pecas: number; modelos: number; pedidos: number; urgentes: number; prontas: number; maisAntigo: number | null };

/** Tem cara de TAMANHO? (PP, M, GG, XGG, G1, 38, 38/40, Único, U) */
const CARA_DE_TAMANHO = /^(p{1,3}|m|g{1,4}|x{1,4}g{1,3}|eg{1,3}|g\d|\d{1,3}([/-]\d{1,3})?|[uú]nico|u|tu)$/i;

/**
 * "Azul Marinho · G" → cor e tamanho (o tamanho é o ÚLTIMO pedaço). O
 * detalhe com UM pedaço só (a peça cadastrada sem cor, ou sem tamanho) vai
 * para o quadrado do tamanho apenas se tiver cara de tamanho — "Dourado"
 * sozinho é cor, não tamanho (achado da revisão).
 */
export function corETamanho(detalhe: string): { cor: string; tamanho: string } {
  const partes = detalhe.split(" · ").map((p) => p.trim()).filter(Boolean);
  if (partes.length === 0) return { cor: "", tamanho: "" };
  if (partes.length === 1) return CARA_DE_TAMANHO.test(partes[0]) ? { cor: "", tamanho: partes[0] } : { cor: partes[0], tamanho: "" };
  return { cor: partes.slice(0, -1).join(" · "), tamanho: partes[partes.length - 1] };
}

const PESO_DO_NIVEL: Record<NivelDaEspera, number> = { alerta: 2, atencao: 1, ok: 0 };
const PESO_DA_SAIDA = { vencida: 2, hoje: 1 } as const;

/** O que tem pressa vem primeiro: previsão vencida ou de hoje, depois o pago há mais tempo. */
function urgente(p: PecaDaTv): boolean {
  return p.nivel === "alerta" || p.sai !== null;
}

export function montarProducaoDaTv(pedidos: PedidoNaTv[], agora: Date = new Date()): { pecas: PecaDaTv[]; placar: PlacarDaProducao } {
  const porPeca = new Map<string, PecaDaTv>();
  const esperando = new Set<string>();
  let prontas = 0;
  for (const o of pedidos) {
    const dias = diasEsperando(o.pagoEm, agora);
    const situacao = situacaoDaPrevisao(o.previsaoEnvio, agora);
    const sai = situacao === "vencida" || situacao === "hoje" ? situacao : null;
    for (const p of o.producao?.pecas ?? []) {
      const pronta = Math.max(0, Math.min(p.quantidade, p.pronta));
      prontas += pronta;
      const falta = p.quantidade - pronta;
      if (falta <= 0) continue;
      esperando.add(o.id);
      const { cor, tamanho } = corETamanho(p.detalhe);
      const atual: PecaDaTv = porPeca.get(p.variantId) ?? {
        chave: p.variantId,
        modelo: p.rotulo,
        cor,
        tamanho,
        quantidade: 0,
        pedidos: [],
        dias: null,
        nivel: "ok",
        sai: null,
        desde: null,
      };
      atual.quantidade += falta;
      atual.pedidos.push({ numero: o.numero, cliente: o.cliente, quantidade: falta });
      if (dias !== null && (atual.dias === null || dias > atual.dias)) atual.dias = dias;
      if (sai && (!atual.sai || PESO_DA_SAIDA[sai] > PESO_DA_SAIDA[atual.sai])) atual.sai = sai;
      if (p.desde && (!atual.desde || p.desde < atual.desde)) atual.desde = p.desde;
      porPeca.set(p.variantId, atual);
    }
  }
  const pecas = [...porPeca.values()].map((p) => ({ ...p, nivel: nivelDaEspera(p.dias) }));
  ordenarParaACostura(pecas);
  const comDias = pecas.map((p) => p.dias).filter((d): d is number => d !== null);
  return {
    pecas,
    placar: {
      pecas: pecas.reduce((s, p) => s + p.quantidade, 0),
      modelos: pecas.length,
      pedidos: esperando.size,
      urgentes: pecas.filter(urgente).reduce((s, p) => s + p.quantidade, 0),
      prontas,
      maisAntigo: comDias.length ? Math.max(...comDias) : null,
    },
  };
}

/** Quanta pressa a peça tem, num número só (maior = mais pressa): envio vencido, envio hoje, depois os dias parado. */
function pressa(p: Pick<PecaDaTv, "sai" | "nivel" | "dias">): number {
  return (p.sai ? PESO_DA_SAIDA[p.sai] : 0) * 1_000_000 + PESO_DO_NIVEL[p.nivel] * 10_000 + Math.min(9_999, (p.dias ?? -1) + 1);
}

/** A cor e o modelo comparados como a pessoa lê: sem caixa, sem acento, sem espaço sobrando. */
export function chaveDeAgrupar(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * A ORDEM DA LISTA é a ordem de costurar: blocos de COR (a linha na máquina
 * não troca), dentro da cor o MODELO junto (o molde não troca), dentro do
 * modelo os tamanhos na ordem da arara. Quem vai na frente é o bloco que tem
 * a peça com mais pressa — a pressa escolhe POR ONDE começar, o agrupamento
 * escolhe o que vem em seguida. Peça sem cor não forma bloco com outra sem
 * cor de modelo diferente (não há linha em comum para aproveitar).
 */
function ordenarParaACostura(pecas: PecaDaTv[]): void {
  const cor = (p: PecaDaTv) => (p.cor ? `c:${chaveDeAgrupar(p.cor)}` : `m:${chaveDeAgrupar(p.modelo)}`);
  const modelo = (p: PecaDaTv) => `${cor(p)}|${chaveDeAgrupar(p.modelo)}`;
  const maior = (chave: (p: PecaDaTv) => string) => {
    const m = new Map<string, number>();
    for (const p of pecas) m.set(chave(p), Math.max(m.get(chave(p)) ?? 0, pressa(p)));
    return m;
  };
  const daCor = maior(cor);
  const doModelo = maior(modelo);
  pecas.sort(
    (a, b) =>
      daCor.get(cor(b))! - daCor.get(cor(a))! ||
      cor(a).localeCompare(cor(b), "pt-BR") ||
      doModelo.get(modelo(b))! - doModelo.get(modelo(a))! ||
      modelo(a).localeCompare(modelo(b), "pt-BR") ||
      compararTamanhos(a.tamanho, b.tamanho) ||
      a.chave.localeCompare(b.chave)
  );
}

export type DicaDeTempo = { tipo: "cor-e-modelo" | "cor" | "modelo"; titulo: string; texto: string; pecas: number };

/**
 * PARA GANHAR TEMPO (a inteligência que o dono desenhou): o que dá para
 * costurar em sequência sem parar a máquina. A régua dele, na ordem do que
 * vale mais: mesma COR E MODELO (não troca linha nem molde) > mesma COR
 * (não troca a linha) > mesmo MODELO (não troca o molde). Só vira dica o
 * que junta de verdade — duas linhas da lista ou mais —, e a dica que só
 * repete outra melhor não aparece (a cor que só tem um modelo já foi dita
 * em "cor e modelo"). É conta pura sobre a lista: nada de IA.
 */
export function dicasParaGanharTempo(pecas: readonly PecaDaTv[], teto = 4): DicaDeTempo[] {
  type Grupo = { nome: string; linhas: number; pecas: number; outros: Set<string> };
  const junta = (m: Map<string, Grupo>, chave: string, nome: string, p: PecaDaTv, outro: string) => {
    const g = m.get(chave) ?? { nome, linhas: 0, pecas: 0, outros: new Set<string>() };
    g.linhas += 1;
    g.pecas += p.quantidade;
    g.outros.add(outro);
    m.set(chave, g);
  };
  const combos = new Map<string, Grupo>();
  const cores = new Map<string, Grupo>();
  const modelos = new Map<string, Grupo>();
  for (const p of pecas) {
    const c = chaveDeAgrupar(p.cor);
    const m = chaveDeAgrupar(p.modelo);
    if (c && m) junta(combos, `${m}|${c}`, `${p.modelo} em ${p.cor}`, p, p.tamanho);
    if (c) junta(cores, c, p.cor, p, m);
    if (m) junta(modelos, m, p.modelo, p, c);
  }
  const n = (q: number) => `${q} peça${q === 1 ? "" : "s"}`;
  const dicas: DicaDeTempo[] = [];
  for (const g of combos.values())
    if (g.linhas >= 2)
      dicas.push({ tipo: "cor-e-modelo", pecas: g.pecas, titulo: `${n(g.pecas)} de ${g.nome}`, texto: "Mesmo molde e mesma linha: o melhor caso. Faça todas de uma vez, só mudando o tamanho." });
  for (const g of cores.values())
    if (g.linhas >= 2 && g.outros.size >= 2)
      dicas.push({ tipo: "cor", pecas: g.pecas, titulo: `${n(g.pecas)} em ${g.nome}`, texto: "Mesma linha na máquina: faça uma atrás da outra, sem trocar a linha." });
  for (const g of modelos.values())
    if (g.linhas >= 2 && g.outros.size >= 2)
      dicas.push({ tipo: "modelo", pecas: g.pecas, titulo: `${g.pecas} × ${g.nome} na fila`, texto: "Mesmo molde: corte e costure em sequência, sem trocar de modelo." });
  const peso = { "cor-e-modelo": 3, cor: 2, modelo: 1 } as const;
  return dicas.sort((a, b) => peso[b.tipo] - peso[a.tipo] || b.pecas - a.pecas || a.titulo.localeCompare(b.titulo, "pt-BR")).slice(0, Math.max(0, teto));
}

export type Chegada = { numero: string; cliente: string; pecas: number; linhas: { chave: string; texto: string }[] };

/** A identidade de "esta peça para este pedido" — é o que CHEGA (a peça já na lista pode ganhar um pedido novo). */
export function chavesDeChegada(pecas: readonly Pick<PecaDaTv, "chave" | "pedidos">[]): string[] {
  return pecas.flatMap((p) => p.pedidos.map((o) => `${p.chave}|${o.numero}`));
}

/**
 * O QUE CHEGOU desde a última leitura, por PEDIDO (é o alerta que cai na
 * tela): a primeira leitura não é chegada (a TV acabou de ligar), e a peça
 * que só mudou de quantidade também não.
 */
export function chegadasNaProducao(antes: readonly string[] | null, pecas: readonly PecaDaTv[]): Chegada[] {
  if (!antes) return [];
  const vistas = new Set(antes);
  const porPedido = new Map<string, Chegada>();
  for (const p of pecas)
    for (const o of p.pedidos) {
      if (vistas.has(`${p.chave}|${o.numero}`)) continue;
      const c = porPedido.get(o.numero) ?? { numero: o.numero, cliente: o.cliente, pecas: 0, linhas: [] };
      c.pecas += o.quantidade;
      c.linhas.push({ chave: p.chave, texto: `${o.quantidade}× ${[p.modelo, p.cor, p.tamanho].filter(Boolean).join(" · ")}` });
      porPedido.set(o.numero, c);
    }
  return [...porPedido.values()];
}

/**
 * O nome da cliente como cabe na linha da TV: as duas primeiras palavras
 * ("Atacadão da Moda" não para no "da": preposição não conta como palavra),
 * sem passar de 24 letras.
 */
export function nomeCurto(cliente: string): string {
  const palavras = cliente.replace(/\s+/g, " ").trim().split(" ");
  const fica: string[] = [];
  let cheias = 0;
  for (const p of palavras) {
    fica.push(p);
    if (!/^(d[aeo]s?|e)$/i.test(p)) cheias += 1;
    if (cheias === 2) break;
  }
  // nunca termina numa preposição solta
  while (fica.length > 1 && /^(d[aeo]s?|e)$/i.test(fica[fica.length - 1])) fica.pop();
  const nome = fica.join(" ");
  return nome.length > 24 ? `${nome.slice(0, 23).trimEnd()}…` : nome;
}

/** A etiqueta de pressa do cartão — null quando não há o que gritar. */
export function avisoDaPeca(p: Pick<PecaDaTv, "sai" | "nivel" | "dias">): { texto: string; tom: "alerta" | "atencao" } | null {
  if (p.sai === "vencida") return { texto: "ENVIO ATRASADO", tom: "alerta" };
  if (p.sai === "hoje") return { texto: "SAI HOJE", tom: "alerta" };
  if (p.nivel === "alerta") return { texto: `${p.dias} DIAS ESPERANDO`, tom: "alerta" };
  if (p.nivel === "atencao") return { texto: `${p.dias} DIAS ESPERANDO`, tom: "atencao" };
  return null;
}

/** "na lista há 3 h" — há quanto tempo a peça foi passada para a produção. */
export function tempoNaLista(desde: string | null, agora: Date = new Date()): string | null {
  if (!desde) return null;
  const ms = agora.getTime() - Date.parse(desde);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const min = Math.floor(ms / 60_000);
  if (min < 60) return min < 2 ? "entrou agora" : `na lista há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `na lista há ${h} h`;
  const d = Math.floor(h / 24);
  return `na lista há ${d} dia${d === 1 ? "" : "s"}`;
}

/** Quantas páginas a lista ocupa e qual fatia é a página pedida (a página fora do fim volta à primeira). */
export function paginaDaTv<T>(itens: T[], porPagina: number, pagina: number): { paginas: number; pagina: number; fatia: T[] } {
  const cabe = Math.max(1, Math.floor(porPagina));
  const paginas = Math.max(1, Math.ceil(itens.length / cabe));
  const atual = ((Math.floor(pagina) % paginas) + paginas) % paginas;
  return { paginas, pagina: atual, fatia: itens.slice(atual * cabe, atual * cabe + cabe) };
}

/** O que a TV diz quando o pedido falha — mantém o último número bom (régua da RN-088). */
export function avisoDaFalhaDaProducao(status: number | null): string {
  if (status === 401) return "a sessão venceu: entre de novo neste aparelho";
  if (status === 403 || status === 404) return "a Separação não está mais disponível para este acesso";
  return "sem conexão";
}

