import { Prisma } from "@prisma/client";
import { db } from "./db";
import { precoHerdadoDoTamanho } from "./preco-por-tamanho";
import { ordenarTamanhos } from "./tamanhos";
import {
  TETO_DE_CORES,
  montarCopias,
  validarCopias,
  type AjusteDaCopia,
  type Recusa,
} from "./outras-cores-regra";

/**
 * RN-121 · O MODELO EM OUTRAS CORES — a parte com banco.
 *
 * Cria, numa transação só, um produto novo para cada cor pedida, copiando do
 * modelo de origem o que é DO MODELO (nome, categoria, preços — inclusive o
 * preço próprio por tamanho, RN-118 —, custo, grade de tamanhos, peso, NCM,
 * composição, mínimo, descrição, etiquetas) e deixando de fora o que é DA
 * PEÇA FÍSICA ou de outro sistema: estoque (nasce zero), fotos e vídeo (são
 * da outra cor), código de barras (o banco gera um novo, RN-059) e o vínculo
 * com a Nuvemshop e o Jueri (a cópia é um produto daqui).
 */

export type ResultadoDasCopias =
  | { ok: true; criados: { id: string; nome: string; codigo: string; cor: string }[]; semSku: boolean; encomendaNaoCopiada: boolean }
  | { ok: false; status: 400 | 404 | 409; erro: string; recusas?: Recusa[] };

export async function criarEmOutrasCores(
  quem: { id: string; name: string; companyId: string; gerencia: boolean },
  produtoId: string,
  ajustes: readonly AjusteDaCopia[],
  opcoes: { ativo: boolean }
): Promise<ResultadoDasCopias> {
  if (ajustes.length === 0) return { ok: false, status: 400, erro: "Escolha pelo menos uma cor." };
  if (ajustes.length > TETO_DE_CORES)
    return { ok: false, status: 400, erro: `São até ${TETO_DE_CORES} cores por vez.` };

  const companyId = quem.companyId;
  // RN-013: o modelo de origem é sempre o da loja da sessão
  const origem = await db.product.findFirst({
    where: { id: produtoId, companyId },
    include: { variants: { orderBy: [{ color: "asc" }, { size: "asc" }] } },
  });
  if (!origem) return { ok: false, status: 404, erro: "Produto não encontrado." };
  if (origem.variants.length === 0)
    return { ok: false, status: 409, erro: "Este modelo ainda não tem tamanhos cadastrados. Cadastre a grade antes de copiar." };

  // a grade na ordem da arara (PP, P, M, G…): é a ordem em que as cópias nascem
  const ordem = ordenarTamanhos(origem.variants.map((v) => v.size.trim()));
  const variants = [...origem.variants].sort((a, b) => ordem.indexOf(a.size.trim()) - ordem.indexOf(b.size.trim()));
  const modelo = { name: origem.name, sku: origem.sku, variants };
  const copias = montarCopias(modelo, ajustes);

  // o que a loja já tem: código de modelo e SKU de variação, comparados pelo
  // que a pessoa VÊ (acento, caixa e espaço não contam — a régua da RN-014)
  const [codigos, skus] = await Promise.all([
    db.product.findMany({ where: { companyId }, select: { sku: true } }),
    db.productVariant.findMany({
      where: { product: { companyId }, sku: { not: null } },
      select: { sku: true },
    }),
  ]);
  const recusas = validarCopias(modelo, copias, {
    codigos: codigos.map((p) => p.sku),
    skus: skus.map((v) => v.sku!).filter(Boolean),
  });
  if (recusas.length) {
    return { ok: false, status: 409, erro: "Algumas cores precisam de ajuste antes de criar.", recusas };
  }

  // A chavinha "vende sob encomenda" (RN-076) é decisão da gerência: quem não
  // é gerência não a LIGA numa peça nova por tabela — a cópia segue a categoria.
  const encomendaNaoCopiada = origem.sobEncomenda === true && !quem.gerencia;
  const sobEncomenda = encomendaNaoCopiada ? null : origem.sobEncomenda;

  try {
    const criados = await db.$transaction(async (tx) => {
      const out: { id: string; nome: string; codigo: string; cor: string }[] = [];
      for (const c of copias) {
        const p = await tx.product.create({
          data: {
            companyId,
            name: c.nome,
            sku: c.codigo,
            category: origem.category,
            brand: origem.brand,
            collection: origem.collection,
            description: origem.description,
            costPrice: origem.costPrice,
            wholesalePrice: origem.wholesalePrice,
            retailPrice: origem.retailPrice,
            minQuantity: origem.minQuantity,
            active: opcoes.ativo,
            tags: origem.tags,
            weightGrams: origem.weightGrams,
            minStock: origem.minStock,
            sobEncomenda,
            ncm: origem.ncm,
            composition: origem.composition,
            unidadeSingular: origem.unidadeSingular,
            unidadePlural: origem.unidadePlural,
            variants: {
              create: c.variacoes.map((v) => ({
                color: c.cor,
                size: v.size,
                sku: v.sku,
                stock: 0,
                // RN-118: o tamanho com preço próprio continua com ele na cor nova
                ...precoHerdadoDoTamanho(origem.variants, v.size),
              })),
            },
          },
          select: { id: true },
        });
        out.push({ id: p.id, nome: c.nome, codigo: c.codigo, cor: c.cor });
      }
      await tx.commEvent.create({
        data: {
          companyId,
          direction: "OUT",
          type: "produtos.outras-cores",
          status: "OK",
          payload: JSON.stringify({
            por: { id: quem.id, nome: quem.name },
            origem: { id: origem.id, nome: origem.name, codigo: origem.sku },
            ativo: opcoes.ativo,
            criados: out,
          }),
        },
      });
      return out;
    }, { timeout: 30_000, maxWait: 10_000 });
    return { ok: true, criados, semSku: copias.some((c) => c.sigla === null), encomendaNaoCopiada };
  } catch (e) {
    // outra aba criou o mesmo código entre a conferência e a gravação: o
    // único do banco barra, nada fica pela metade (é uma transação só)
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, status: 409, erro: "Um destes códigos acabou de ser usado em outro produto. Confira e tente de novo." };
    }
    throw e;
  }
}
