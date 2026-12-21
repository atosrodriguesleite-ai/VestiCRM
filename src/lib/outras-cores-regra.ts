/**
 * RN-121 · O MODELO EM OUTRAS CORES — a parte PURA (a tela e a porta leem
 * daqui; nada de banco neste arquivo, ele chega ao navegador).
 *
 * Pedido do dono (21/12/2026): a loja cadastra UM PRODUTO POR COR e, depois
 * de criar o primeiro, repetia o cadastro inteiro para cada cor. Aqui mora o
 * que se pode decidir sem banco: qual é "a cor" do modelo de origem, como o
 * nome, o código e o SKU de cada cópia são SUGERIDOS, e o que é recusado.
 *
 * Sugestão é palpite: tudo é editável na janela, e quem confere de verdade é
 * o servidor (`validarCopias`), sobre o que existe na loja naquele instante.
 */

export const TETO_DE_CORES = 30;
export const TETO_DO_CODIGO = 60;
export const TETO_DA_SIGLA = 12;

/** comparação "pelo que a pessoa vê": sem acento, sem caixa, espaços arrumados */
export function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
export function chave(s: string | null | undefined): string {
  return semAcento(String(s ?? "")).toLowerCase().replace(/\s+/g, " ").trim();
}
/** a régua do SKU (RN-014): acento, caixa e ESPAÇO não contam */
export function chaveDoSku(s: string | null | undefined): string {
  return chave(s).replace(/[\s\u00a0]+/g, "");
}

type VariacaoDeOrigem = { color: string; size: string; sku: string | null };

/** As cores do modelo de origem, sem repetir, na ordem em que aparecem. */
export function coresDoModelo(variants: readonly { color: string }[]): string[] {
  const vistas = new Set<string>();
  const cores: string[] = [];
  for (const v of variants) {
    const k = chave(v.color);
    if (!k || vistas.has(k)) continue;
    vistas.add(k);
    cores.push(v.color.trim());
  }
  return cores;
}

/**
 * "A cor" do modelo: só existe quando ele tem UMA (o produto-por-cor). Com
 * várias cores não há o que trocar no nome nem no código — a cópia nasce com
 * a cor nova acrescentada ao código.
 */
export function corUnica(variants: readonly { color: string }[]): string | null {
  const cores = coresDoModelo(variants);
  return cores.length === 1 ? cores[0] : null;
}

const ehAscii = (s: string) => !/[^\x00-\x7f]/.test(s);

/** a cor nova escrita no "jeito" do trecho que ela substitui */
function noJeitoDe(modelo: string, corNova: string, textoInteiro: string, codigo: boolean): string {
  let cor = corNova.trim();
  // só o CÓDIGO sem acento perde o acento da cor; o nome nunca ("Blusa Café")
  if (codigo && ehAscii(textoInteiro)) cor = semAcento(cor);
  const letras = modelo.replace(/[^A-Za-zÀ-ÿ]/g, "");
  if (letras && letras === letras.toUpperCase()) return cor.toUpperCase();
  if (letras && letras === letras.toLowerCase()) return cor.toLowerCase();
  return cor;
}

/**
 * Troca a cor antiga pela nova dentro de um texto (nome ou código), sem ligar
 * para acento e caixa. Procura a cor inteira ("Azul Marinho") e, não achando,
 * a palavra mais longa dela ("MARINHO" em "DQM - MARINHO") — palavra curta
 * (menos de 4 letras) não conta, para "Cru" não casar com "Cruzado". Só troca
 * palavra INTEIRA.
 */
export function trocarCorNoTexto(
  texto: string,
  corAntiga: string | null,
  corNova: string,
  codigo = false
): { texto: string; trocou: boolean } {
  if (!corAntiga || !chave(corAntiga) || !chave(corNova)) return { texto, trocou: false };
  // o texto sem acento tem o MESMO tamanho do original só quando cada letra
  // acentuada é um caractere só (NFC) — é assim que as posições se alinham
  const original = texto.normalize("NFC");
  const plano = semAcento(original).toLowerCase();
  if (plano.length !== original.length) return { texto, trocou: false };

  const palavras = chave(corAntiga).split(" ");
  const candidatos = [
    chave(corAntiga),
    ...[...palavras].filter((p) => p.length >= 4).sort((a, b) => b.length - a.length),
  ];
  for (const alvo of candidatos) {
    const padrao = alvo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    const m = new RegExp(`(^|[^a-z0-9])(${padrao})(?=$|[^a-z0-9])`).exec(plano);
    if (!m) continue;
    const inicio = m.index + m[1].length;
    const fim = inicio + m[2].length;
    const trecho = original.slice(inicio, fim);
    return {
      texto: original.slice(0, inicio) + noJeitoDe(trecho, corNova, original, codigo) + original.slice(fim),
      trocou: true,
    };
  }
  return { texto, trocou: false };
}

/** O nome da cópia: a cor trocada quando o nome a traz; senão, o mesmo nome. */
export function sugerirNome(nome: string, corAntiga: string | null, corNova: string): string {
  return trocarCorNoTexto(nome, corAntiga, corNova).texto;
}

/**
 * O código da cópia: "DQM - MARINHO" → "DQM - PRETO". Se o código não traz a
 * cor, ela é acrescentada no fim ("DQM" → "DQM - PRETO"), no jeito do código.
 */
export function sugerirCodigo(
  codigo: string,
  corAntiga: string | null,
  corNova: string,
  padrao: PadraoDoSku | null = null
): string {
  const r = trocarCorNoTexto(codigo, corAntiga, corNova, true);
  if (r.trocou) return r.texto.slice(0, TETO_DO_CODIGO);
  const base = codigo.trim();
  // o código traz a SIGLA da cor ("RQD-MAR"): troca pela sigla nova ("RQD-PRE")
  if (padrao) {
    const ps = pedacos(base);
    const i = ps.findIndex((p, k) => k % 2 === 0 && k > 0 && chave(p) === chave(padrao.sigla));
    const nova = sugerirSigla(padrao, corNova);
    if (i > 0 && nova) {
      ps[i] = nova;
      return ps.join("").slice(0, TETO_DO_CODIGO);
    }
  }
  const cor = noJeitoDe(base || "A", corNova, base, true);
  return (base ? `${base} - ${cor}` : cor).slice(0, TETO_DO_CODIGO);
}

/** os pedaços do SKU e o que os separa: "RQD-MAR-P" → ["RQD","-","MAR","-","P"] */
function pedacos(sku: string): string[] {
  return sku.split(/([-_./\s]+)/);
}

export type PadraoDoSku = {
  /** posição do pedaço da cor entre os pedaços do SKU (com separadores) */
  indice: number;
  /** a sigla de hoje ("MAR") */
  sigla: string;
  /** de qual palavra da cor ela saiu (0 = a primeira); -1 = iniciais */
  palavra: number;
};

/**
 * Descobre ONDE a cor mora no SKU das variações ("RQD-MAR-P": o "MAR" de
 * Marinho). Só vale quando o modelo tem uma cor só, TODAS as variações com
 * SKU concordam na posição e na sigla, e o pedaço não é o tamanho. Sem
 * certeza devolve null — e as cópias nascem SEM SKU, que é melhor que SKU
 * repetido (SKU repetido trava a ligação com a loja online, RN-014/RN-072).
 */
export function padraoDoSku(variants: readonly VariacaoDeOrigem[]): PadraoDoSku | null {
  const cor = corUnica(variants);
  if (!cor) return null;
  const comSku = variants.filter((v) => (v.sku ?? "").trim());
  if (comSku.length === 0 || comSku.length !== variants.length) return null;
  const palavras = chave(cor).split(" ").map((p) => p.replace(/[^a-z0-9]/g, ""));
  const iniciais = palavras.map((p) => p[0] ?? "").join("");

  let achado: PadraoDoSku | null = null;
  for (const v of comSku) {
    const ps = pedacos(v.sku!.trim());
    let daVez: PadraoDoSku | null = null;
    // do segundo pedaço em diante primeiro: o primeiro costuma ser o modelo
    const ordem = [...ps.keys()].filter((i) => i % 2 === 0);
    ordem.push(ordem.shift()!);
    for (const i of ordem) {
      const p = chave(ps[i]).replace(/[^a-z0-9]/g, "");
      // o primeiro pedaço costuma ser o MODELO ("MA-001-P"): só vale como cor com 3+ letras
      if (p.length < (i === 0 ? 3 : 2) || p === chaveDoSku(v.size)) continue;
      const palavra = palavras.findIndex((w) => w.startsWith(p));
      if (palavra >= 0) {
        daVez = { indice: i, sigla: ps[i], palavra };
        break;
      }
      if (palavras.length > 1 && p === iniciais) {
        daVez = { indice: i, sigla: ps[i], palavra: -1 };
        break;
      }
    }
    if (!daVez) return null;
    if (achado && (achado.indice !== daVez.indice || chave(achado.sigla) !== chave(daVez.sigla))) return null;
    achado = achado ?? daVez;
  }
  return achado;
}

/** A sigla da cor nova, no tamanho e no jeito da sigla de hoje ("MAR" → "PRE"). */
export function sugerirSigla(padrao: PadraoDoSku, corNova: string): string {
  const palavras = chave(corNova).split(" ").map((p) => p.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  if (palavras.length === 0) return "";
  let sigla: string;
  if (padrao.palavra === -1 && palavras.length > 1) sigla = palavras.map((p) => p[0]).join("");
  else {
    // a mesma posição da palavra de hoje; a cor nova mais curta usa a última
    const palavra = palavras[Math.min(Math.max(padrao.palavra, 0), palavras.length - 1)];
    sigla = palavra.slice(0, Math.max(2, padrao.sigla.length));
  }
  const maiuscula = padrao.sigla === padrao.sigla.toUpperCase();
  return maiuscula ? sigla.toUpperCase() : sigla;
}

/** o SKU da variação com a sigla nova no lugar da antiga */
export function skuComSigla(sku: string, padrao: PadraoDoSku, sigla: string): string {
  const ps = pedacos(sku.trim());
  if (padrao.indice >= ps.length) return sku.trim();
  ps[padrao.indice] = sigla.trim();
  return ps.join("");
}

export type AjusteDaCopia = { cor: string; nome?: string; codigo?: string; sigla?: string };

export type Copia = {
  cor: string;
  nome: string;
  codigo: string;
  /** a sigla da cor no SKU (null = o modelo não tem padrão de SKU) */
  sigla: string | null;
  variacoes: { size: string; sku: string | null }[];
};

export type ModeloDeOrigem = {
  name: string;
  sku: string;
  variants: readonly VariacaoDeOrigem[];
};

/** os tamanhos da grade de origem, sem repetir, na ordem em que chegam */
export function tamanhosDoModelo(variants: readonly { size: string }[]): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const v of variants) {
    const k = v.size.trim();
    if (!k || vistos.has(k)) continue;
    vistos.add(k);
    out.push(k);
  }
  return out;
}

/**
 * Monta as cópias: o que a pessoa digitou vale; o que ficou em branco é
 * sugerido. A MESMA função roda na janela (a prévia) e na porta (o que é
 * gravado) — a prévia nunca promete o que a porta não faz.
 */
export function montarCopias(origem: ModeloDeOrigem, ajustes: readonly AjusteDaCopia[]): Copia[] {
  const antiga = corUnica(origem.variants);
  const padrao = padraoDoSku(origem.variants);
  const tamanhos = tamanhosDoModelo(origem.variants);
  return ajustes.map((a) => {
    const cor = a.cor.replace(/\s+/g, " ").trim();
    const sigla = padrao ? (a.sigla !== undefined ? a.sigla.trim() : sugerirSigla(padrao, cor)) : null;
    return {
      cor,
      nome: a.nome !== undefined ? a.nome.trim() : sugerirNome(origem.name, antiga, cor),
      codigo: a.codigo !== undefined ? a.codigo.trim() : sugerirCodigo(origem.sku, antiga, cor, padrao),
      sigla,
      variacoes: tamanhos.map((size) => {
        const de = origem.variants.find((v) => v.size.trim() === size);
        const sku = padrao && sigla && de?.sku ? skuComSigla(de.sku, padrao, sigla) : null;
        return { size, sku };
      }),
    };
  });
}

export type Recusa = { cor: string; campo: "cor" | "nome" | "codigo" | "sigla"; frase: string };

/**
 * O que NÃO pode ser criado, dizendo qual cor e qual campo. `existentes` é o
 * que a loja já tem (a porta lê do banco; a janela confere só o lote).
 */
export function validarCopias(
  origem: ModeloDeOrigem,
  copias: readonly Copia[],
  existentes: { codigos: readonly string[]; skus: readonly string[] } = { codigos: [], skus: [] }
): Recusa[] {
  const recusas: Recusa[] = [];
  const doModelo = new Set(coresDoModelo(origem.variants).map(chave));
  const codigos = new Set([...existentes.codigos.map(chaveDoSku), chaveDoSku(origem.sku)]);
  const skus = new Set([
    ...existentes.skus.map(chaveDoSku),
    ...origem.variants.map((v) => chaveDoSku(v.sku)).filter(Boolean),
  ]);
  const coresDoLote = new Set<string>();

  for (const c of copias) {
    const recusar = (campo: Recusa["campo"], frase: string) => recusas.push({ cor: c.cor, campo, frase });
    const k = chave(c.cor);
    if (!k) {
      recusar("cor", "Escreva o nome da cor.");
      continue;
    }
    if (c.cor.length > 40) recusar("cor", "O nome da cor está longo demais (até 40 letras).");
    if (doModelo.has(k)) recusar("cor", "Este modelo já é desta cor.");
    else if (coresDoLote.has(k)) recusar("cor", "Esta cor está repetida na lista.");
    coresDoLote.add(k);

    if (!c.nome) recusar("nome", "O nome não pode ficar em branco.");
    else if (c.nome.length > 120) recusar("nome", "O nome está longo demais (até 120 letras).");

    const kc = chaveDoSku(c.codigo);
    if (!kc) recusar("codigo", "O código do modelo não pode ficar em branco.");
    else if (c.codigo.length > TETO_DO_CODIGO) recusar("codigo", `O código está longo demais (até ${TETO_DO_CODIGO} letras).`);
    else if (codigos.has(kc)) recusar("codigo", `Já existe um modelo com o código "${c.codigo}".`);
    codigos.add(kc);

    if (c.sigla !== null) {
      if (!c.sigla) recusar("sigla", "Escreva a sigla da cor para o SKU.");
      else if (c.sigla.length > TETO_DA_SIGLA || /[\s]/.test(c.sigla))
        recusar("sigla", `A sigla é curta e sem espaço (até ${TETO_DA_SIGLA} letras).`);
      else {
        const repetido = c.variacoes.find((v) => v.sku && skus.has(chaveDoSku(v.sku)));
        if (repetido) recusar("sigla", `O SKU "${repetido.sku}" já existe. Troque a sigla desta cor.`);
      }
      for (const v of c.variacoes) if (v.sku) skus.add(chaveDoSku(v.sku));
    }
  }
  return recusas;
}
