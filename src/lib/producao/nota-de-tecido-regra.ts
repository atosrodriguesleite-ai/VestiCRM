/**
 * A NOTA FISCAL DE TECIDO VIRA ESTOQUE DE TECIDO (RN-122) — a parte PURA.
 *
 * Pedido do dono (30/12/2026): "seria possível o sistema ler uma nota fiscal
 * para lançar no estoque de tecidos? Salvar quilos, valor do quilo, e
 * reconhecer o nome do tecido e somar automaticamente."
 *
 * Quem fala é o XML da NF-e (o arquivo que o fornecedor manda junto do PDF):
 * ali os números são campos, não desenho. Ler o PDF seria adivinhar coluna —
 * e aqui o número vira CUSTO do tecido.
 *
 * Réguas:
 *  1. o valor do quilo é SEMPRE conta do servidor: valor da linha ÷ quilos;
 *  2. linha que não é vendida em kg não tem os quilos adivinhados — a pessoa
 *     informa o peso;
 *  3. o nome é reconhecido pelo CÓDIGO DO PRODUTO DO FORNECEDOR (memória
 *     aprendida no primeiro lançamento). Sem memória, o sistema só SUGERE
 *     (tecido cujo nome aparece na descrição) e a pessoa confirma.
 */

import { bloco, campo, TETO_DO_XML } from "@/lib/nfe/xml-da-nota";

export type ItemDaNota = {
  /** número da linha na nota (nItem) */
  n: number;
  codigo: string;
  descricao: string;
  unidade: string;
  quantidade: number;
  valorUnitario: number;
  /** valor da linha já com o desconto dela (vProd − vDesc) */
  valorTotal: number;
  /** a linha é vendida em quilos (aí os quilos são os da nota) */
  emKg: boolean;
};

export type NotaDeTecido = {
  chave: string;
  numero: string;
  serie: string;
  /** "2026-12-18" */
  emitidaEm: string | null;
  emitente: { nome: string; cnpj: string };
  destinatario: { nome: string; documento: string };
  valorTotal: number;
  /** true = protocolo de autorização presente; null = XML sem protocolo */
  autorizada: boolean | null;
  /** natureza da operação, como o fornecedor escreveu */
  natureza: string;
  /**
   * Nota de REMESSA (por conta e ordem / venda à ordem): a operação costuma
   * ter também uma nota de VENDA, com OUTRA chave, para a mesma mercadoria —
   * lançar as duas dobraria o estoque. A tela avisa.
   */
  remessa: boolean;
  itens: ItemDaNota[];
};

export type LeituraDaNotaDeTecido =
  | { ok: true; nota: NotaDeTecido }
  | { ok: false; frase: string };

const soDigitos = (s: string) => s.replace(/\D/g, "");

/** número de campo de XML ("15.3800"); torto vira NaN */
function numero(texto: string): number {
  if (!/^-?\d+(\.\d+)?$/.test(texto.trim())) return NaN;
  return Number(texto);
}

/** todos os blocos `<det nItem="N">…</det>` da nota, com o número da linha */
function linhas(xml: string): { n: number; miolo: string }[] {
  const out: { n: number; miolo: string }[] = [];
  const abre = /<(?:[A-Za-z0-9_]+:)?det(?=[\s>])([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = abre.exec(xml))) {
    const comeco = m.index + m[0].length;
    const fim = /<\/(?:[A-Za-z0-9_]+:)?det\s*>/.exec(xml.slice(comeco));
    if (!fim) break;
    const n = Number(/nItem\s*=\s*["'](\d+)["']/.exec(m[1])?.[1] ?? out.length + 1);
    out.push({ n, miolo: xml.slice(comeco, comeco + fim.index) });
    abre.lastIndex = comeco + fim.index;
  }
  return out;
}

/** CFOPs de remessa por conta e ordem e de venda à ordem (dentro e fora do estado) */
const CFOP_DE_REMESSA = new Set(["5923", "6923", "5924", "6924"]);

export function ehRemessa(natureza: string, cfops: string[]): boolean {
  return /\bremessa\b/i.test(natureza) || cfops.some((c) => CFOP_DE_REMESSA.has(c));
}

export function ehQuilo(unidade: string): boolean {
  return /^(kg|kgs|kilo|kilos|quilo|quilos|k)$/i.test(unidade.trim().replace(/\./g, ""));
}

const AUTORIZADA = new Set(["100", "150"]);

/** Lê do XML da NF-e o cabeçalho e as linhas. Recusa em vez de adivinhar. */
export function lerNotaDeTecido(xml: string): LeituraDaNotaDeTecido {
  if (typeof xml !== "string" || !xml.trim())
    return { ok: false, frase: "O arquivo está vazio." };
  if (xml.length > TETO_DO_XML)
    return { ok: false, frase: "O arquivo é grande demais para ser uma nota fiscal." };
  const inf = /<(?:[A-Za-z0-9_]+:)?infNFe(?=[\s>])([^>]*)>/.exec(xml);
  if (!inf)
    return {
      ok: false,
      frase:
        "Este arquivo não é o XML de uma nota fiscal (NF-e). Use o arquivo .xml que o fornecedor manda junto do PDF da nota.",
    };
  const prot = bloco(xml, "infProt");
  const chave =
    soDigitos(/Id\s*=\s*["']NFe(\d{44})["']/.exec(inf[1])?.[1] ?? "") ||
    soDigitos(campo(prot, "chNFe"));
  if (chave.length !== 44)
    return { ok: false, frase: "Não achei a chave de acesso da nota neste arquivo." };

  let autorizada: boolean | null = null;
  if (prot != null) {
    const cStat = campo(prot, "cStat");
    if (!AUTORIZADA.has(cStat))
      return {
        ok: false,
        frase: `Esta nota não está autorizada (situação ${cStat || "desconhecida"} na SEFAZ). Só nota autorizada entra no estoque.`,
      };
    autorizada = true;
  }

  const ide = bloco(xml, "ide");
  const emit = bloco(xml, "emit");
  const dest = bloco(xml, "dest");
  const cnpj = soDigitos(campo(emit, "CNPJ") || campo(emit, "CPF"));
  const nome = campo(emit, "xNome");
  if (!cnpj || !nome)
    return { ok: false, frase: "A nota está sem o fornecedor (emitente)." };

  const itens: ItemDaNota[] = [];
  const cfops: string[] = [];
  for (const { n, miolo } of linhas(xml)) {
    const prod = bloco(miolo, "prod");
    if (prod == null) continue;
    const quantidade = numero(campo(prod, "qCom"));
    const vProd = numero(campo(prod, "vProd"));
    const vDesc = numero(campo(prod, "vDesc") || "0");
    const unit = numero(campo(prod, "vUnCom") || "0");
    const descricao = campo(prod, "xProd");
    if (!descricao || !(quantidade > 0) || !(vProd >= 0))
      return {
        ok: false,
        frase: `A linha ${n} da nota está sem descrição, quantidade ou valor — o arquivo parece incompleto.`,
      };
    const unidade = campo(prod, "uCom");
    cfops.push(campo(prod, "CFOP"));
    itens.push({
      n,
      codigo: campo(prod, "cProd"),
      descricao,
      unidade,
      quantidade,
      valorUnitario: Number.isFinite(unit) ? unit : 0,
      valorTotal: centavos(vProd - (Number.isFinite(vDesc) ? vDesc : 0)),
      emKg: ehQuilo(unidade),
    });
  }
  if (itens.length === 0)
    return { ok: false, frase: "A nota não tem nenhuma linha de produto." };
  if (new Set(itens.map((i) => i.n)).size !== itens.length)
    return { ok: false, frase: "A nota tem linhas com o mesmo número — o arquivo está torto." };

  const dh = campo(ide, "dhEmi") || campo(ide, "dEmi");
  const dia = /^(\d{4})-(\d{2})-(\d{2})/.exec(dh);
  const total = numero(campo(bloco(xml, "ICMSTot"), "vNF"));
  return {
    ok: true,
    nota: {
      chave,
      numero: campo(ide, "nNF"),
      serie: campo(ide, "serie"),
      emitidaEm: dia ? `${dia[1]}-${dia[2]}-${dia[3]}` : null,
      emitente: { nome, cnpj },
      destinatario: {
        nome: campo(dest, "xNome"),
        documento: soDigitos(campo(dest, "CNPJ") || campo(dest, "CPF")),
      },
      valorTotal: Number.isFinite(total) ? total : 0,
      autorizada,
      natureza: campo(ide, "natOp"),
      remessa: ehRemessa(campo(ide, "natOp"), cfops),
      itens,
    },
  };
}

export const centavos = (v: number) => Math.round(v * 100) / 100;

/**
 * O valor do quilo: valor da linha ÷ quilos, com 4 casas (o fornecedor
 * escreve 5; com 2, 47,97 kg × o arredondado já não fecha com a nota).
 */
export function precoPorKg(valorTotal: number, kg: number): number {
  if (!(kg > 0) || !(valorTotal >= 0)) return 0;
  return Math.round((valorTotal / kg) * 10000) / 10000;
}

/** sem acento, sem caixa, só letra e número, espaço único */
export function limpo(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const contemPalavras = (frase: string, palavras: string) =>
  palavras !== "" && ` ${frase} `.includes(` ${palavras} `);

/** cores que toda confecção usa — somadas às que a loja já tem cadastradas */
export const CORES_COMUNS = [
  "Preto", "Branco", "Off White", "Azul Marinho", "Marinho", "Azul", "Vermelho", "Rosa",
  "Pink", "Bege", "Nude", "Cinza", "Mescla", "Verde", "Verde Militar", "Marrom", "Café",
  "Chocolate", "Vinho", "Amarelo", "Laranja", "Lilás", "Roxo", "Terracota", "Caramelo",
];

/**
 * A cor escrita na descrição da nota: a MAIS LONGA das cores conhecidas que
 * aparece como palavra inteira ("Azul Marinho" ganha de "Azul"). Sem
 * nenhuma, vazio — a pessoa escreve.
 */
export function corNaDescricao(descricao: string, conhecidas: string[]): string {
  const d = limpo(descricao);
  let melhor = "";
  for (const cor of conhecidas) {
    const c = limpo(cor);
    if (c.length < 3 || !contemPalavras(d, c)) continue;
    if (c.length > limpo(melhor).length) melhor = cor.trim();
  }
  return melhor;
}

export type TecidoConhecido = { id: string; name: string; active?: boolean };

/**
 * Sem memória: o tecido da loja cujo NOME inteiro aparece na descrição da
 * nota ("POLIAMIDA" em "…92% POLIAMIDA+8% ELASTANO"). O nome mais longo
 * vence; empate entre dois nomes do mesmo tamanho não sugere nada (seria
 * sorteio). É SUGESTÃO — a tela pede a conferência.
 */
export function tecidoParecido(descricao: string, tecidos: TecidoConhecido[]): string | null {
  const d = limpo(descricao);
  let melhor: { id: string; tam: number } | null = null;
  let empate = false;
  for (const t of tecidos) {
    if (t.active === false) continue;
    const nome = limpo(t.name);
    if (nome.length < 3 || !contemPalavras(d, nome)) continue;
    if (!melhor || nome.length > melhor.tam) {
      melhor = { id: t.id, tam: nome.length };
      empate = false;
    } else if (nome.length === melhor.tam) empate = true;
  }
  return melhor && !empate ? melhor.id : null;
}

export type FichaSugerida = {
  name: string;
  widthM: number | null;
  grammage: number | null;
  yieldMPerKg: number | null;
  composition: string | null;
};

/**
 * O que dá para tirar da descrição para um tecido NOVO: largura, gramatura,
 * composição e o nome (o texto antes da composição, sem a cor). O rendimento
 * sai da conta 1000 ÷ (gramatura × largura). Tudo editável na tela.
 */
export function fichaDaDescricao(descricao: string, cor: string): FichaSugerida {
  const larg = /largura\s*:?\s*(\d+(?:[.,]\d+)?)\s*m\b/i.exec(descricao);
  const gram =
    /gramatura\s*:?\s*(\d{2,4})/i.exec(descricao) ??
    /(\d{2,4})\s*g(?:r|rs)?\s*\/\s*m\s*(?:2|²)/i.exec(descricao);
  const comp = /\d{1,3}\s*%\s*[A-Za-zÀ-ú]+(?:\s*[+,/e]\s*\d{1,3}\s*%\s*[A-Za-zÀ-ú]+)*/.exec(descricao);
  const widthM = larg ? Number(larg[1].replace(",", ".")) : null;
  const grammage = gram ? Number(gram[1]) : null;
  let nome = (comp ? descricao.slice(0, comp.index) : descricao).trim();
  if (cor) {
    const alvo = limpo(cor).split(" ").join("\\s+");
    nome = nome.replace(new RegExp(`(^|\\s)${alvo}(?=\\s|$)`, "i"), " ");
  }
  nome = nome.replace(/\s+/g, " ").trim().slice(0, 80);
  return {
    name: nome || descricao.slice(0, 80),
    widthM: widthM && widthM > 0 && widthM <= 10 ? widthM : null,
    grammage: grammage && grammage > 0 ? grammage : null,
    yieldMPerKg:
      widthM && grammage && widthM > 0 && grammage > 0
        ? Math.round((1000 / (grammage * widthM)) * 100) / 100
        : null,
    composition: comp ? comp[0].replace(/\s+/g, " ").trim().slice(0, 120) : null,
  };
}

/**
 * O NOME QUE VÁRIAS LINHAS TÊM EM COMUM: as palavras iguais do COMEÇO.
 * "VIVA LIGHT LISO … OHANA PAC" e "VIVA LIGHT LISO CACTO PAC …" → "VIVA
 * LIGHT LISO". Precisa de pelo menos duas palavras iguais e uma delas de
 * verdade (não só número); senão não há nome em comum.
 */
export function nomeEmComum(nomes: string[]): string | null {
  const listas = nomes.map((n) => n.trim().split(/\s+/).filter(Boolean));
  if (listas.length < 2 || listas.some((l) => l.length === 0)) return null;
  let n = 0;
  while (listas.every((l) => n < l.length && limpo(l[n]) === limpo(listas[0][n]) && limpo(l[n]) !== "")) n++;
  const comum = listas[0].slice(0, n);
  if (comum.length < 2 || !comum.some((p) => /[a-z]{3,}/.test(limpo(p)))) return null;
  return comum.join(" ").slice(0, 80);
}

/**
 * UM TECIDO, VÁRIAS CORES (RN-123): o fornecedor escreve a cor dentro do
 * nome do produto, com nomes dele ("OHANA", "RUBY WINE"), e cada linha da
 * nota sugeria um tecido novo diferente. As linhas com a MESMA largura,
 * gramatura e composição (as três lidas da descrição) e o mesmo começo de
 * nome são o mesmo artigo: o nome sugerido passa a ser o começo em comum,
 * e, como linhas com o mesmo nome viram UM tecido, a nota cria um tecido
 * com uma cor em cada linha. Devolve o nome novo por linha, ou nulo onde o
 * nome fica como está.
 */
export function nomesDoMesmoArtigo(fichas: FichaSugerida[]): (string | null)[] {
  const grupos = new Map<string, number[]>();
  fichas.forEach((f, i) => {
    if (f.widthM == null || f.grammage == null || !f.composition) return;
    const chave = `${f.widthM}|${f.grammage}|${limpo(f.composition)}`;
    grupos.set(chave, [...(grupos.get(chave) ?? []), i]);
  });
  const nomes: (string | null)[] = fichas.map(() => null);
  for (const indices of grupos.values()) {
    if (indices.length < 2) continue;
    const comum = nomeEmComum(indices.map((i) => fichas[i].name));
    if (comum) for (const i of indices) nomes[i] = comum;
  }
  return nomes;
}

/** `description` é como o fornecedor escreveu a linha quando ela foi lançada */
export type Memoria = { productCode: string; fabricId: string; color: string; description?: string };

export type Sugestao = {
  fabricId: string | null;
  color: string;
  /**
   * "lembrado" = já lançado antes com este código; "pelo-nome" = código novo,
   * mas a descrição bate com o histórico do fornecedor; "parecido" = palpite
   */
  origem: "lembrado" | "pelo-nome" | "parecido" | null;
  ficha: FichaSugerida;
};

/** teto de memórias comparadas par a par (a conta é N²) */
const TETO_DO_HISTORICO = 300;
/** o pedaço que muda entre duas descrições (a cor) é curto */
const TETO_DO_MIOLO = 4;
/** e o resto da frase tem que ser igual em pelo menos este tanto de palavras */
const MINIMO_EM_COMUM = 3;

const palavrasDe = (texto: string) => limpo(texto).split(" ").filter(Boolean);
const temPalavra = (ps: string[]) => ps.some((p) => /[a-z]{3,}/.test(p));

/** quantas palavras iguais no começo e no fim — ou nulo se o que muda não tem cara de cor */
function corte(pa: string[], pb: string[]): { ini: number; fim: number } | null {
  let ini = 0;
  while (ini < pa.length && ini < pb.length && pa[ini] === pb[ini]) ini++;
  let fim = 0;
  while (
    fim < pa.length - ini &&
    fim < pb.length - ini &&
    pa[pa.length - 1 - fim] === pb[pb.length - 1 - fim]
  )
    fim++;
  const ma = pa.length - ini - fim;
  const mb = pb.length - ini - fim;
  if (ini + fim < MINIMO_EM_COMUM) return null;
  if (ma === 0 || mb === 0 || ma > TETO_DO_MIOLO || mb > TETO_DO_MIOLO) return null;
  if (!temPalavra(pa.slice(ini, pa.length - fim)) || !temPalavra(pb.slice(ini, pb.length - fim)))
    return null;
  return { ini, fim };
}

/**
 * O que MUDA entre duas descrições do mesmo fornecedor: tira o começo e o fim
 * iguais e devolve o miolo de cada uma, com as palavras VIZINHAS dele.
 * "…MALHA RUBY WINE PAC…" contra "…MALHA PRETO PAC…" dá "ruby wine" e
 * "preto", entre "malha" e "pac". Só vale quando os dois miolos são curtos,
 * têm palavra de verdade e o resto da frase é igual.
 */
export function mioloQueMuda(
  a: string,
  b: string
): { deA: string; deB: string; antes: string; depois: string } | null {
  const pa = palavrasDe(a);
  const pb = palavrasDe(b);
  const c = corte(pa, pb);
  if (!c) return null;
  return {
    deA: pa.slice(c.ini, pa.length - c.fim).join(" "),
    deB: pb.slice(c.ini, pb.length - c.fim).join(" "),
    antes: pa[c.ini - 1] ?? "",
    depois: pa[pa.length - c.fim] ?? "",
  };
}

/** como o fornecedor chama uma cor, e ENTRE quais palavras esse nome aparece */
export type CorDoFornecedor = { nome: string; antes: string; depois: string; cor: string };

type Lembranca = {
  m: Memoria;
  ps: string[];
  texto: string;
  /** de onde até onde, nas palavras DESTA descrição, mora a cor (pelas irmãs) */
  faixa: { de: number; ate: number } | null;
};
type Historico = { itens: Lembranca[]; cores: CorDoFornecedor[] };

/** o histórico é o mesmo para todas as linhas da nota: monta-se UMA vez por lista */
const guardado = new WeakMap<Memoria[], Historico>();

function historicoDe(memorias: Memoria[]): Historico {
  const ja = guardado.get(memorias);
  if (ja) return ja;
  const itens: Lembranca[] = memorias
    .filter((m) => m.description)
    .slice(0, TETO_DO_HISTORICO)
    .map((m) => {
      const ps = palavrasDe(m.description!);
      return { m, ps, texto: ps.join(" "), faixa: null };
    });
  const mapa = new Map<string, CorDoFornecedor>();
  const duvida = new Set<string>();
  const anotar = (nome: string, antes: string, depois: string, cor: string) => {
    const chave = `${antes}|${nome}|${depois}`;
    if (duvida.has(chave)) return;
    const tem = mapa.get(chave);
    if (!tem) mapa.set(chave, { nome, antes, depois, cor: cor.trim() });
    else if (limpo(tem.cor) !== limpo(cor)) {
      // o mesmo nome, no mesmo lugar, para duas cores daqui: dúvida, não vale
      mapa.delete(chave);
      duvida.add(chave);
    }
  };
  const alargar = (l: Lembranca, de: number, ate: number) => {
    l.faixa = l.faixa
      ? { de: Math.min(l.faixa.de, de), ate: Math.max(l.faixa.ate, ate) }
      : { de, ate };
  };
  for (let i = 0; i < itens.length; i++)
    for (let j = i + 1; j < itens.length; j++) {
      const a = itens[i];
      const b = itens[j];
      // só o MESMO tecido em cores DIFERENTES ensina onde mora a cor
      if (a.m.fabricId !== b.m.fabricId) continue;
      if (!a.m.color.trim() || !b.m.color.trim() || limpo(a.m.color) === limpo(b.m.color)) continue;
      const c = corte(a.ps, b.ps);
      if (!c) continue;
      const antes = a.ps[c.ini - 1] ?? "";
      const depois = a.ps[a.ps.length - c.fim] ?? "";
      anotar(a.ps.slice(c.ini, a.ps.length - c.fim).join(" "), antes, depois, a.m.color);
      anotar(b.ps.slice(c.ini, b.ps.length - c.fim).join(" "), antes, depois, b.m.color);
      alargar(a, c.ini, a.ps.length - c.fim);
      alargar(b, c.ini, b.ps.length - c.fim);
    }
  const h = { itens, cores: [...mapa.values()] };
  guardado.set(memorias, h);
  return h;
}

/**
 * COMO O FORNECEDOR CHAMA CADA COR, aprendido do histórico: duas linhas já
 * lançadas no MESMO tecido, em cores DIFERENTES, cuja descrição só muda num
 * pedaço curto — esse pedaço é o nome da cor para o fornecedor ("ruby wine"
 * → "Vinho"). O nome vale só NO MESMO LUGAR (entre as mesmas palavras
 * vizinhas): de AZUL MARINHO e AZUL ROYAL aprende-se "royal depois de azul",
 * que não serve para VERDE ROYAL (achado da revisão). O mesmo nome, no mesmo
 * lugar, apontando para duas cores daqui é dúvida, e sai.
 */
export function coresDoFornecedor(memorias: Memoria[]): CorDoFornecedor[] {
  return historicoDe(memorias).cores;
}

/** a cor do fornecedor escrita nesta descrição, no lugar em que foi aprendida */
function corPeloHistorico(ps: string[], cores: CorDoFornecedor[]): string | null {
  let melhor: { cor: string; tam: number } | null = null;
  let empate = false;
  for (const c of cores) {
    const nome = c.nome.split(" ");
    for (let p = 0; p + nome.length <= ps.length; p++) {
      if (!nome.every((n, k) => ps[p + k] === n)) continue;
      if ((ps[p - 1] ?? "") !== c.antes || (ps[p + nome.length] ?? "") !== c.depois) continue;
      if (!melhor || c.nome.length > melhor.tam) {
        melhor = { cor: c.cor, tam: c.nome.length };
        empate = false;
      } else if (c.nome.length === melhor.tam && limpo(c.cor) !== limpo(melhor.cor)) empate = true;
      break;
    }
  }
  return melhor && !empate ? melhor.cor : null;
}

/** largura, gramatura e composição iguais — o que faz dois artigos serem o mesmo tecido */
function mesmaFicha(a: string, b: string): boolean {
  const fa = fichaDaDescricao(a, "");
  const fb = fichaDaDescricao(b, "");
  return (
    fa.widthM === fb.widthM &&
    fa.grammage === fb.grammage &&
    limpo(fa.composition ?? "") === limpo(fb.composition ?? "")
  );
}

/**
 * A linha nova e a lembrada são o MESMO artigo em outra cor? Só com PROVA de
 * que o pedaço que muda é o lugar da COR — senão "LISA" contra "CANELADA"
 * (outro artigo) passava por cor (achado da revisão). Vale uma de duas:
 *  - o pedaço da lembrada É a cor que a loja deu a ela ("0005 preto" → Preto);
 *  - o pedaço cai dentro de onde o histórico já viu a cor mudar nesse artigo.
 */
function mesmoArtigoEmOutraCor(ps: string[], descricao: string, l: Lembranca): boolean {
  const c = corte(ps, l.ps);
  if (!c || !mesmaFicha(descricao, l.m.description!)) return false;
  const de = c.ini;
  const ate = l.ps.length - c.fim;
  const letras = l.ps.slice(de, ate).filter((p) => !/^\d+$/.test(p)).join(" ");
  if (letras !== "" && letras === limpo(l.m.color)) return true;
  return !!l.faixa && de >= l.faixa.de && ate <= l.faixa.ate;
}

/**
 * CÓDIGO NOVO, NOME CONHECIDO. O fornecedor troca o código do produto (ou é
 * uma cor que nunca veio), mas a descrição conta a história:
 *  - descrição IGUAL a uma já lançada → o mesmo tecido e a mesma cor (se o
 *    histórico discorda sobre o tecido, é dúvida: não diz tecido nenhum);
 *  - o mesmo artigo em outra cor (`mesmoArtigoEmOutraCor`) → o mesmo TECIDO,
 *    se todas as lembradas concordam;
 *  - a cor: o nome que o fornecedor usa e o histórico já ensinou, no lugar em
 *    que foi aprendido (`coresDoFornecedor`; o nome mais longo vence).
 * Não achou com segurança, devolve nulo no campo — nunca chuta.
 */
export function reconhecerPeloNome(
  descricao: string,
  memorias: Memoria[],
  tecidoVale: (fabricId: string) => boolean
): { fabricId: string | null; color: string | null } {
  const h = historicoDe(memorias);
  const ps = palavrasDe(descricao);
  const texto = ps.join(" ");
  const vivas = h.itens.filter((l) => tecidoVale(l.m.fabricId));
  const cor = corPeloHistorico(ps, h.cores);

  const iguais = vivas.filter((l) => l.texto === texto);
  if (iguais.length > 0) {
    if (new Set(iguais.map((l) => l.m.fabricId)).size !== 1) return { fabricId: null, color: cor };
    const umaCor = new Set(iguais.map((l) => limpo(l.m.color))).size === 1;
    return { fabricId: iguais[0].m.fabricId, color: umaCor ? iguais[0].m.color : cor };
  }

  const irmas = vivas.filter((l) => mesmoArtigoEmOutraCor(ps, descricao, l));
  const fabricId =
    irmas.length > 0 && new Set(irmas.map((l) => l.m.fabricId)).size === 1
      ? irmas[0].m.fabricId
      : null;
  return { fabricId, color: cor };
}

/** A sugestão de UMA linha: a memória do código manda; depois o nome; por fim o palpite. */
export function sugerirLinha(
  item: Pick<ItemDaNota, "codigo" | "descricao">,
  memorias: Memoria[],
  tecidos: TecidoConhecido[],
  cores: string[]
): Sugestao {
  // só tecido ATIVO: a janela só lista os ativos, e um id fora da lista
  // faria o campo mostrar um tecido e lançar em outro (achado da revisão)
  const ativo = (id: string) => tecidos.some((t) => t.id === id && t.active !== false);
  const lembrado = item.codigo
    ? memorias.find((m) => m.productCode === item.codigo && ativo(m.fabricId))
    : undefined;
  if (lembrado) {
    const ficha = fichaDaDescricao(item.descricao, lembrado.color);
    return { fabricId: lembrado.fabricId, color: lembrado.color, origem: "lembrado", ficha };
  }
  const nome = reconhecerPeloNome(item.descricao, memorias, ativo);
  const cor = nome.color ?? corNaDescricao(item.descricao, cores);
  const ficha = fichaDaDescricao(item.descricao, cor);
  if (nome.fabricId) return { fabricId: nome.fabricId, color: cor, origem: "pelo-nome", ficha };
  const parecido = tecidoParecido(item.descricao, tecidos);
  return { fabricId: parecido, color: cor, origem: parecido ? "parecido" : null, ficha };
}
