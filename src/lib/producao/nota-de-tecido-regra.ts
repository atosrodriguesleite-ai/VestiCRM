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

export type Memoria = { productCode: string; fabricId: string; color: string };

export type Sugestao = {
  fabricId: string | null;
  color: string;
  /** "lembrado" = já lançado antes com este código; "parecido" = palpite pelo nome */
  origem: "lembrado" | "parecido" | null;
  ficha: FichaSugerida;
};

/** A sugestão de UMA linha: a memória manda; sem ela, o palpite. */
export function sugerirLinha(
  item: Pick<ItemDaNota, "codigo" | "descricao">,
  memorias: Memoria[],
  tecidos: TecidoConhecido[],
  cores: string[]
): Sugestao {
  const lembrado = item.codigo
    ? memorias.find(
        // só tecido ATIVO: a janela só lista os ativos, e um id fora da lista
        // faria o campo mostrar um tecido e lançar em outro (achado da revisão)
        (m) =>
          m.productCode === item.codigo &&
          tecidos.some((t) => t.id === m.fabricId && t.active !== false)
      )
    : undefined;
  const cor = lembrado?.color ?? corNaDescricao(item.descricao, cores);
  const ficha = fichaDaDescricao(item.descricao, cor);
  if (lembrado) return { fabricId: lembrado.fabricId, color: cor, origem: "lembrado", ficha };
  const parecido = tecidoParecido(item.descricao, tecidos);
  return { fabricId: parecido, color: cor, origem: parecido ? "parecido" : null, ficha };
}
