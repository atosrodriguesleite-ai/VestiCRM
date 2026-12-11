/**
 * A REGRA DO BIPE (RN-060) — pura, a MESMA no navegador e no servidor.
 *
 * O leitor manda um código; a resposta tem que sair na hora (o navegador
 * decide sem esperar o servidor) e tem que ser a mesma que o servidor
 * daria na segunda tranca. Por isso a decisão mora aqui, sem banco:
 *
 *   • peça que NÃO está no pedido → recusada ("peça errada");
 *   • peça do pedido já completa → recusada ("quantidade a mais") —
 *     é o mesmo erro do outro lado, e o pacote sairia com peça a mais;
 *   • senão → aceita, e a contagem daquela linha sobe 1.
 *
 * Código inválido (dígito verificador errado, leitura truncada) nem chega a
 * ser procurado: é recusado como "código ilegível".
 */

import { lerCodigoBipado } from "./ean13";
import { PAID_ORDER_STATUSES } from "../orders";

/** Status em que o pedido JÁ SAIU da loja: não há mais o que separar. */
const SAIU_DA_LOJA = new Set<string>(["ENVIADO", "ENTREGUE"]);

/**
 * Pedidos que entram na fila de separação: PAGOS (RN-001) e ainda dentro da
 * loja. Derivado da lista de venda, não escrito à mão — status novo no fluxo
 * entra aqui sozinho (o teste confere contra a lista do Estoque).
 */
export const STATUS_NA_FILA = PAID_ORDER_STATUSES.filter((s) => !SAIU_DA_LOJA.has(s));

/**
 * O pedido SAIU da fila nesta troca de status? (estava em status de fila e
 * o novo não é) — é quando o rascunho da separação é descartado. Uma
 * função só para as duas portas que tiram pedido da fila: a tela do pedido
 * e o cancelamento vindo da Nuvemshop.
 */
export function saiuDaFila(de: string, para: string): boolean {
  const fila = STATUS_NA_FILA as readonly string[];
  return fila.includes(de) && !fila.includes(para);
}

/**
 * O PACOTE mudou? Compara o que o pedido pedia (variação × quantidade) com
 * o que passa a pedir. Editar só preço ou desconto não muda o pacote — e
 * mandar de volta para a fila um pedido já separado por causa de um
 * centavo faria a equipe conferir de novo o que já está pronto (achado da
 * revisão). Item sem variação (texto livre) conta pelo nome.
 */
export function pacoteMudou(
  antes: { variantId: string | null; name?: string; quantity: number }[],
  depois: { variantId: string | null; name?: string; quantity: number }[]
): boolean {
  const somar = (lista: typeof antes) => {
    const m = new Map<string, number>();
    for (const i of lista) {
      const chave = i.variantId ?? `nome:${i.name ?? ""}`;
      m.set(chave, (m.get(chave) ?? 0) + i.quantity);
    }
    return m;
  };
  const a = somar(antes);
  const d = somar(depois);
  if (a.size !== d.size) return true;
  for (const [k, q] of a) if (d.get(k) !== q) return true;
  return false;
}

export type ItemDaSeparacao = {
  variantId: string;
  rotulo: string;
  detalhe: string;
  codigo: string;
  /** quantidade no pedido */
  pedida: number;
  /** quantas já foram bipadas */
  bipada: number;
  /** quantas a loja declarou em FALTA (não tinha na arara) */
  falta: number;
  /**
   * quantas foram CONFERIDAS NA MÃO, com um clique na linha (sem leitor).
   * Contam para fechar a linha, mas são ditas à parte na tela e no
   * histórico: o clique não confere a peça como o leitor confere.
   * Opcional na leitura: separação gravada antes do campo não o tem.
   */
  naMao?: number;
  /**
   * quantas foram PASSADAS PARA A PRODUÇÃO (RN-116): não tem na arara e a
   * confecção vai fazer. NÃO fecham a linha — o pedido ESPERA por elas, e
   * só conclui quando chegarem (bipe ou conferência na mão) ou quando
   * alguém decidir que sai sem elas (falta). Nunca passa do que está aberto.
   */
  producao?: number;
  /** quando a linha foi passada para a produção (ISO) — quem grava é o servidor */
  producaoEm?: string;
  /**
   * quantas das que estão na produção já ficaram PRONTAS (RN-117): a
   * confecção entregou e a expedição avisou. É só o AVISO — a peça continua
   * aberta até ser bipada ou conferida no pedido. Nunca passa de `producao`.
   */
  pronta?: number;
  /** quando foi marcada pronta (ISO) — quem grava é o servidor */
  prontaEm?: string;
};

/** Quantas peças da linha já têm destino: bipada, conferida na mão ou em falta. */
export function resolvidas(i: ItemDaSeparacao): number {
  return i.bipada + (i.naMao ?? 0) + i.falta;
}

/**
 * A PRODUÇÃO CABE NO QUE ESTÁ ABERTO (RN-116): a peça que chegou e foi
 * conferida (bipe ou mão), ou a que virou falta, SAI da produção sozinha —
 * ninguém precisa lembrar de "dar baixa" na lista. Toda função que mexe
 * numa linha passa por aqui.
 */
export function comProducaoNoTeto(i: ItemDaSeparacao, porConferencia = false): ItemDaSeparacao {
  const antes = Math.max(0, Math.floor(i.producao ?? 0));
  const cabe = Math.max(0, Math.min(antes, i.pedida - resolvidas(i)));
  // A PRONTA ACOMPANHA (RN-117): a peça que saiu da produção porque foi
  // CONFERIDA (bipe ou mão) é a que estava pronta — sai dela primeiro. Saindo
  // por outro motivo (falta, quantidade diminuída) quem sai é a que ainda
  // não ficou pronta; a pronta só é cortada no que não cabe mais.
  const eraPronta = Math.max(0, Math.floor(i.pronta ?? 0));
  const pronta = Math.max(0, Math.min(cabe, eraPronta - (porConferencia ? antes - cabe : 0)));
  if (cabe > 0 && cabe === i.producao && pronta === (i.pronta ?? 0) && (pronta > 0 || !("pronta" in i || "prontaEm" in i))) return i;
  // sem nada na produção o campo SOME (e a data com ele): linha limpa é
  // igual à de antes do recurso existir
  const { producao: _antes, producaoEm, pronta: _pronta, prontaEm, ...resto } = i;
  void _antes;
  void _pronta;
  if (cabe <= 0) return "producao" in i || "producaoEm" in i || "pronta" in i || "prontaEm" in i ? resto : i;
  return {
    ...resto,
    producao: cabe,
    ...(producaoEm ? { producaoEm } : {}),
    ...(pronta > 0 ? { pronta, ...(prontaEm ? { prontaEm } : {}) } : {}),
  };
}

/** Peças da linha que estão na produção e AINDA NÃO ficaram prontas (RN-117). */
export function aindaNaProducao(i: ItemDaSeparacao): number {
  return Math.max(0, (i.producao ?? 0) - (i.pronta ?? 0));
}

/** Peças da linha que ainda não têm destino NENHUM: nem conferidas, nem em falta, nem na produção. */
export function semDestino(i: ItemDaSeparacao): number {
  return Math.max(0, i.pedida - resolvidas(i) - (i.producao ?? 0));
}

export type ResultadoDoBipe =
  | { aceito: true; indice: number; item: ItemDaSeparacao; completa: boolean }
  | { aceito: false; motivo: "codigo-ilegivel" | "peca-errada" | "quantidade-a-mais"; indice: number | null; frase: string };

export function avaliarBipe(itens: ItemDaSeparacao[], entrada: string): ResultadoDoBipe {
  const codigo = lerCodigoBipado(entrada);
  if (!codigo) {
    return { aceito: false, motivo: "codigo-ilegivel", indice: null, frase: "Código ilegível. Bipe de novo." };
  }
  const indice = itens.findIndex((i) => i.codigo === codigo);
  if (indice < 0) {
    return { aceito: false, motivo: "peca-errada", indice: null, frase: "Peça ERRADA: não está neste pedido." };
  }
  const item = itens[indice];
  if (resolvidas(item) >= item.pedida) {
    return {
      aceito: false,
      motivo: "quantidade-a-mais",
      indice,
      frase: `${[item.rotulo, item.detalhe].filter(Boolean).join(" ")} já está completa (${item.pedida}). Peça a mais.`,
    };
  }
  const novo = comProducaoNoTeto({ ...item, bipada: item.bipada + 1 }, true);
  return { aceito: true, indice, item: novo, completa: resolvidas(novo) >= novo.pedida };
}

/** Aplica um bipe aceito e devolve a lista nova (sem mexer na antiga). */
export function aplicarBipe(itens: ItemDaSeparacao[], r: ResultadoDoBipe): ItemDaSeparacao[] {
  if (!r.aceito) return itens;
  return itens.map((i, k) => (k === r.indice ? r.item : i));
}

export function resumoDaSeparacao(itens: ItemDaSeparacao[]) {
  const pedidas = itens.reduce((s, i) => s + i.pedida, 0);
  const bipadas = itens.reduce((s, i) => s + i.bipada, 0);
  const faltas = itens.reduce((s, i) => s + i.falta, 0);
  const naMao = itens.reduce((s, i) => s + (i.naMao ?? 0), 0);
  const producao = itens.reduce((s, i) => s + (i.producao ?? 0), 0);
  /** das que estão na produção, quantas já ficaram prontas e esperam a conferência (RN-117) */
  const prontas = itens.reduce((s, i) => s + (i.pronta ?? 0), 0);
  const faltamBipar = pedidas - bipadas - naMao - faltas;
  /** só falta a produção entregar: nada mais para separar agora (peça pronta É trabalho para agora) */
  const soFaltaProducao = producao > 0 && faltamBipar === producao && prontas === 0;
  return { pedidas, bipadas, naMao, faltas, producao, prontas, faltamBipar, soFaltaProducao, completa: faltamBipar <= 0 };
}

/**
 * Só conclui com TODA linha fechada: bipada + falta declarada = pedida.
 * Pedido SEM peça com código (item de texto livre, SKU da Nuvemshop que não
 * casou, peça apagada) conclui como "conferido na mão" — senão ele ficava
 * na cabeça da fila para sempre, sem saída (achado da revisão).
 */
export function podeConcluir(itens: ItemDaSeparacao[], semCodigo = 0): boolean {
  if (itens.length === 0) return semCodigo > 0;
  return itens.every((i) => resolvidas(i) === i.pedida);
}

/**
 * O PEDIDO DE AGORA manda nas quantidades e nos códigos; o que está GRAVADO
 * manda nas contagens (bipada e falta, nunca acima do que o pedido pede
 * hoje). É a única leitura da separação em andamento — abrir, bipar,
 * declarar falta e concluir passam por aqui, então a lojista que edita o
 * pedido no meio (peça nova, quantidade a mais) tem a mudança no bipe
 * seguinte, sem fechar a separação.
 */
export function mesclarComGravado(doPedido: ItemDaSeparacao[], gravados: ItemDaSeparacao[]): ItemDaSeparacao[] {
  const porId = new Map(gravados.map((g) => [g.variantId, g]));
  return doPedido.map((i) => {
    const g = porId.get(i.variantId);
    if (!g) return i;
    const bipada = Math.max(0, Math.min(i.pedida, g.bipada));
    // a ordem do que cabe: o bipe (prova do leitor) primeiro, depois a
    // conferência na mão, e a falta no que sobrou
    const naMao = Math.max(0, Math.min(i.pedida - bipada, g.naMao ?? 0));
    const falta = Math.max(0, Math.min(i.pedida - bipada - naMao, g.falta));
    // e a produção só no que continua aberto (RN-116)
    return comProducaoNoTeto({
      ...i,
      bipada,
      naMao,
      falta,
      ...(g.producao ? { producao: g.producao, ...(g.producaoEm ? { producaoEm: g.producaoEm } : {}) } : {}),
      ...(g.producao && g.pronta ? { pronta: g.pronta, ...(g.prontaEm ? { prontaEm: g.prontaEm } : {}) } : {}),
    });
  });
}

/** Marca uma quantidade em falta numa linha (nunca além do que ainda não foi bipado). */
export function declararFalta(itens: ItemDaSeparacao[], variantId: string, falta: number): ItemDaSeparacao[] {
  return itens.map((i) =>
    i.variantId === variantId
      ? comProducaoNoTeto({ ...i, falta: Math.max(0, Math.min(i.pedida - i.bipada - (i.naMao ?? 0), Math.floor(Number.isFinite(falta) ? falta : 0))) })
      : i
  );
}

/**
 * PASSAR PARA A PRODUÇÃO (RN-116, pedido do dono em 10/12/2026: "as que não
 * têm estoque precisam ser passadas para produção"): diz QUANTAS peças da
 * linha a confecção vai fazer. Cabe em tudo que não foi conferido (pedida −
 * bipada − na mão); a FALTA cede o lugar se preciso — quem tinha marcado
 * "sai sem ela" e mudou de ideia troca num gesto só. Zero tira da produção.
 * A linha continua ABERTA: o pedido espera.
 */
export function passarParaProducao(itens: ItemDaSeparacao[], variantId: string, quantidade: number): ItemDaSeparacao[] {
  return itens.map((i) => {
    if (i.variantId !== variantId) return i;
    const teto = Math.max(0, i.pedida - i.bipada - (i.naMao ?? 0));
    const producao = Math.max(0, Math.min(teto, Number.isFinite(quantidade) ? Math.floor(quantidade) : 0));
    return comProducaoNoTeto({ ...i, falta: Math.min(i.falta, teto - producao), producao });
  });
}

/**
 * MARCAR COMO PRONTA (RN-117, pedido do dono em 11/12/2026: "depois que são
 * produzidos, teria que ter uma forma de informar que foi feito e voltar
 * para separação"): a expedição avisa que a peça deste pedido voltou da
 * produção. Vale para TUDO que a linha tem lá (pedido por pedido, decisão
 * do dono); desmarcar zera. É só o aviso: a linha continua aberta e fecha
 * no bipe ou na conferência — "pronta" que fechasse a linha deixaria o
 * pedido concluir sem ninguém ter posto a peça na caixa.
 */
export function marcarPronta(itens: ItemDaSeparacao[], variantId: string, pronta: boolean): ItemDaSeparacao[] {
  return itens.map((i) => {
    if (i.variantId !== variantId) return i;
    const { prontaEm: _em, ...resto } = i;
    void _em;
    // a data é de quando ficou pronta: desmarcar a apaga, marcar de novo é o servidor quem carimba
    return comProducaoNoTeto({ ...resto, pronta: pronta ? (i.producao ?? 0) : 0, ...(pronta && i.prontaEm ? { prontaEm: i.prontaEm } : {}) });
  });
}

export type PecaParaProducao = {
  variantId: string;
  rotulo: string;
  detalhe: string;
  quantidade: number;
  desde: string | null;
  /** quantas dessas já ficaram prontas e esperam a conferência no pedido (RN-117) */
  pronta: number;
};

/**
 * O QUE UM PEDIDO TEM NA PRODUÇÃO (RN-116), para a fila e para a folha:
 * as peças, o total e se SÓ FALTA ELA (tudo o mais já tem destino — o
 * pedido não tem o que separar agora, só esperar). Nulo sem nada lá.
 */
export function producaoDoPedido(
  itens: ItemDaSeparacao[]
): { pecas: PecaParaProducao[]; total: number; prontas: number; nadaParaSeparar: boolean; soFaltaEla: boolean } | null {
  const pecas = itens
    .filter((i) => (i.producao ?? 0) > 0)
    .map((i) => ({
      variantId: i.variantId,
      rotulo: i.rotulo,
      detalhe: i.detalhe,
      quantidade: i.producao ?? 0,
      desde: i.producaoEm ?? null,
      pronta: Math.min(i.producao ?? 0, i.pronta ?? 0),
    }));
  if (pecas.length === 0) return null;
  const prontas = pecas.reduce((s, p) => s + p.pronta, 0);
  // tudo o mais já tem destino: fora a produção, não há peça para separar
  const nadaParaSeparar = itens.every((i) => semDestino(i) === 0);
  // com peça PRONTA o pedido tem o que fazer agora (conferir): não é "só esperar" (RN-117)
  return { pecas, total: pecas.reduce((s, p) => s + p.quantidade, 0), prontas, nadaParaSeparar, soFaltaEla: prontas === 0 && nadaParaSeparar };
}

/**
 * CONFERIR NA MÃO (sem leitor): um clique na linha fecha o que FALTA dela
 * — o que ainda não foi bipado nem declarado em falta — como "conferido na
 * mão"; desmarcar zera só essa parte (bipe e falta ficam). É por LINHA, não
 * por peça: 30 regatas da mesma cor e tamanho são um clique, não trinta.
 * Quem chama é a tela (resposta na hora) e o servidor (a contagem que vale),
 * pela mesma função.
 */
export function marcarNaMao(itens: ItemDaSeparacao[], variantId: string, marcar: boolean): ItemDaSeparacao[] {
  if (!marcar) return definirNaMao(itens, variantId, 0);
  // COM PEÇA NA PRODUÇÃO (RN-116) o toque fecha só o que está SEM destino —
  // "tenho 26 na arara, 4 a confecção faz" não pode virar 30 conferidas e
  // apagar a produção num toque. Quando só resta a produção, o toque quer
  // dizer "chegou": aí fecha tudo.
  const linha = itens.find((i) => i.variantId === variantId);
  const livres = linha ? semDestino(linha) : 0;
  return definirNaMao(itens, variantId, linha && livres > 0 ? (linha.naMao ?? 0) + livres : Number.MAX_SAFE_INTEGER);
}

/**
 * SÓ PARTE DA LINHA (pedido do dono, 10/12/2026: "preciso de 8 e só tenho 4"):
 * o − e o + da linha dizem QUANTAS foram conferidas na mão. O número pedido
 * nunca passa do que sobra da linha (pedida − bipada − falta) nem desce de
 * zero — quem chama pode pedir "todas" com um número grande. O resto da
 * linha continua aberto: fecha com bipe, com mais peças ou com a falta.
 */
export function definirNaMao(itens: ItemDaSeparacao[], variantId: string, quantidade: number): ItemDaSeparacao[] {
  return itens.map((i) => {
    if (i.variantId !== variantId) return i;
    const teto = Math.max(0, i.pedida - i.bipada - i.falta);
    const n = Number.isFinite(quantidade) ? Math.floor(quantidade) : 0;
    return comProducaoNoTeto({ ...i, naMao: Math.max(0, Math.min(teto, n)) }, true);
  });
}

/**
 * O que o toque na linha faz agora: com peça ainda aberta, fecha o que falta
 * (inclusive a linha marcada só em parte pelo − e +); fechada com peça
 * conferida na mão, desmarca; fechada só por bipe ou falta, nada.
 */
export function acaoDoClique(i: ItemDaSeparacao): "marcar" | "desmarcar" | null {
  if (resolvidas(i) < i.pedida) return "marcar";
  return (i.naMao ?? 0) > 0 ? "desmarcar" : null;
}

/** Lê a lista gravada (JSON) — só o que é válido; linha torta cai fora. */
export function lerItensDaSeparacao(json: string | null | undefined): ItemDaSeparacao[] {
  if (!json) return [];
  try {
    const lido = JSON.parse(json);
    if (!Array.isArray(lido)) return [];
    const saida: ItemDaSeparacao[] = [];
    for (const e of lido) {
      if (!e || typeof e !== "object") continue;
      const o = e as Record<string, unknown>;
      if (typeof o.variantId !== "string" || typeof o.codigo !== "string" || typeof o.pedida !== "number") continue;
      saida.push({
        variantId: o.variantId,
        rotulo: typeof o.rotulo === "string" ? o.rotulo : "",
        detalhe: typeof o.detalhe === "string" ? o.detalhe : "",
        codigo: o.codigo,
        pedida: Math.max(0, Math.floor(o.pedida)),
        bipada: typeof o.bipada === "number" ? Math.max(0, Math.floor(o.bipada)) : 0,
        falta: typeof o.falta === "number" ? Math.max(0, Math.floor(o.falta)) : 0,
        naMao: typeof o.naMao === "number" ? Math.max(0, Math.floor(o.naMao)) : 0,
        ...(typeof o.producao === "number" && o.producao > 0
          ? {
              producao: Math.floor(o.producao),
              ...(typeof o.producaoEm === "string" ? { producaoEm: o.producaoEm.slice(0, 40) } : {}),
              ...(typeof o.pronta === "number" && o.pronta > 0
                ? {
                    pronta: Math.min(Math.floor(o.producao), Math.floor(o.pronta)),
                    ...(typeof o.prontaEm === "string" ? { prontaEm: o.prontaEm.slice(0, 40) } : {}),
                  }
                : {}),
            }
          : {}),
      });
    }
    return saida;
  } catch {
    return [];
  }
}

/**
 * A CONTAGEM DO SERVIDOR É A QUE VALE na conclusão: bipada é o que o
 * servidor confirmou, bipe a bipe (a segunda tranca) — o número que o
 * navegador manda NÃO sobe contagem nenhuma (subir seria concluir "4 de 4
 * bipadas" sem um bipe confirmado, achado da revisão). O que vem do
 * navegador é só a FALTA declarada (decisão de quem está na arara), e cabe
 * no que ainda não foi bipado nem conferido na mão. A conferência na mão
 * também é a do SERVIDOR (cada clique é gravado na porta dele).
 */
export function conciliarContagens(
  servidor: ItemDaSeparacao[],
  navegador: { variantId: string; falta: number }[]
): ItemDaSeparacao[] {
  const porId = new Map(navegador.map((n) => [n.variantId, n]));
  return servidor.map((s) => {
    const n = porId.get(s.variantId);
    if (!n) return s;
    // a falta do navegador NÃO engole o que o servidor tem na produção: a
    // peça que outra tela passou para a produção não vira "sai sem ela" calada
    // (a falta declarada nesta tela já chegou pela porta dela, que cede o lugar)
    const falta = Math.max(0, Math.min(s.pedida - s.bipada - (s.naMao ?? 0) - (s.producao ?? 0), Math.floor(n.falta)));
    return comProducaoNoTeto({ ...s, falta });
  });
}
