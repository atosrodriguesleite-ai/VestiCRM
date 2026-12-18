import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { enquadramentoSchema } from "@/lib/enquadramento";
import { db } from "@/lib/db";
import { isManagerUp } from "@/lib/scope";
import { aplicarParDaUnidade } from "@/lib/catalogo/unidade";
import { requireUser, AuthError } from "@/lib/auth";
import { ajustarEstoqueDentro } from "@/lib/estoque/ajuste";
import { decidirAjuste, decidirVarejoParaNuvemshop, donoDoEstoque, donoDoPreco, fraseDaRecusa, FRASE_VAREJO_ZERO_NUVEMSHOP, NOME_DO_DONO, rotuloDaPeca } from "@/lib/estoque/dono-do-estoque";
import { conferirRemocaoDeVariacoes } from "@/lib/estoque/remover-variacoes";
import { espelharPrecoSemQuebrar } from "@/lib/nuvemshop";
import { marcarPrecoPendente } from "@/lib/nuvemshop-preco-pendente";
import { decidirPrecoProprio, mudouPrecoProprio, precoDoTamanho, precoHerdadoDoTamanho } from "@/lib/preco-por-tamanho";

const patchSchema = z.object({
  name: z.string().min(1).optional(),
  // código do modelo (o SKU de cada variação fica em `variantStocks`)
  sku: z.string().trim().min(1).max(60).optional(),
  category: z.string().min(1).optional(),
  brand: z.string().nullable().optional(),
  collection: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  // composição (tecido) para a etiqueta de composição (RN-059); vazio = a da categoria
  composition: z.string().trim().max(300).nullable().optional(),
  // vende sob encomenda (RN-076): null segue a categoria; true/false a peça manda
  sobEncomenda: z.boolean().nullable().optional(),
  // como chamar a unidade DESTA peça no catálogo (RN-068); vazio = segue a categoria/loja
  unidadeSingular: z.string().max(60).nullable().optional(),
  unidadePlural: z.string().max(60).nullable().optional(),
  videoUrl: z.string().nullable().optional(),
  costPrice: z.number().nonnegative().optional(),
  wholesalePrice: z.number().nonnegative().optional(),
  retailPrice: z.number().nonnegative().optional(),
  minQuantity: z.number().int().positive().optional(),
  weightGrams: z.number().int().min(1).max(30000).nullable().optional(), // frete
  tags: z.string().nullable().optional(),
  active: z.boolean().optional(),
  imageUrl: z.string().min(1).optional(), // legado: troca a foto única
  // galeria completa em ordem (a primeira é a CAPA): itens com `id` são fotos
  // que já existem (mantidas), itens com `url` são fotos novas (data-URL)
  // `color` = capa por cor: a cor que a foto mostra (null = sem etiqueta).
  // Ausente (undefined) preserva a etiqueta atual — cliente antigo não apaga.
  images: z
    .array(
      z
        .object({
          id: z.string().optional(),
          url: z.string().optional(),
          color: z.string().max(60).nullable().optional(),
          // RN-107: a janela 3:4 do card — ausente preserva, null tira
          enquadramento: enquadramentoSchema,
        })
        .refine((e) => e.id || e.url)
    )
    .max(10)
    .optional(),
  variantStocks: z
    .array(
      z.object({
        id: z.string().min(1),
        // ausente = "não mexi no estoque" — a tela só manda o número da
        // variação que a pessoa DIGITOU (RN-050): mandar o carregado de todas
        // desfazia a reserva da venda que entrou enquanto a ficha estava aberta
        stock: z.number().int().nonnegative().optional(),
        /** o número que a tela mostrava — a porta recusa se já mudou */
        visto: z.number().int().nonnegative().optional(),
        sku: z.string().max(60).nullable().optional(),
        // trocar a COR da variação já existente (reflete na hora no
        // catálogo público, sem precisar apagar e recriar a grade)
        color: z.string().min(1).max(40).optional(),
        // RN-118: preço PRÓPRIO do tamanho. Ausente = "não mexi" (a tela só
        // manda o que a pessoa digitou); null = volta a seguir o preço da
        // peça; zero não é preço (o tamanho sairia de graça)
        retailPrice: z.number().positive().max(1_000_000).nullable().optional(),
        wholesalePrice: z.number().positive().max(1_000_000).nullable().optional(),
      })
    )
    .optional(),
  // gestão da grade: adicionar novas combinações cor × tamanho e remover
  addVariants: z
    .array(
      z.object({
        color: z.string().min(1),
        size: z.string().min(1),
        stock: z.number().int().nonnegative().default(0),
      })
    )
    .optional(),
  removeVariantIds: z.array(z.string()).optional(),
});

// a transação da ficha tem teto de 30s (fotos em data-URL): a função tem
// que viver mais que ela, senão morre no meio e a conexão fica pendurada
export const maxDuration = 60;

/**
 * A tela Produtos não pergunta o motivo (a tela de CONTAGEM, com motivo de
 * verdade, é o Inventário); o livro registra de onde veio o ajuste.
 */
const MOTIVO_DA_TELA_PRODUTOS = "edição do produto";

/** Recusa vinda de dentro da transação: derruba tudo e vira resposta. */
class RecusaDaGrade extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    // RN-068: o par da unidade é conferido pela MESMA régua da vitrine (uma
    // função para as três portas) — metade preenchida deixaria "3 conjunto"
    const erroUnidade = aplicarParDaUnidade(parsed.data);
    if (erroUnidade) return NextResponse.json({ error: erroUnidade }, { status: 400 });

    const product = await db.product.findFirst({
      where: { id, companyId: user.companyId },
      include: { variants: true, images: { orderBy: { order: "asc" } } },
    });
    if (!product) {
      return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
    }

    const {
      imageUrl,
      images: imageList,
      variantStocks,
      addVariants,
      removeVariantIds,
      ...data
    } = parsed.data;

    // A CHAVINHA "VENDE SOB ENCOMENDA" (RN-076) é regra de venda — o estoque
    // passa a poder ficar negativo —, então só a gerência a muda (a
    // vendedora que edita a ficha manda o valor carregado; igual passa). A
    // peça da Nuvemshop aceita (o negativo fica aqui, lá vai zero); a do
    // JUERI não: a sync dele grava o número de lá duas vezes por dia, sem
    // porta de volta, e o "a produzir" sumiria na rodada seguinte.
    if (data.sobEncomenda !== undefined && data.sobEncomenda !== product.sobEncomenda) {
      if (!isManagerUp(user)) {
        return NextResponse.json(
          { error: "Só a gerência liga ou desliga a venda sob encomenda." },
          { status: 403 }
        );
      }
      if (data.sobEncomenda === true && product.jueriId) {
        return NextResponse.json(
          { error: "Esta peça é controlada pelo Jueri: o estoque é de lá, e ela não vende sob encomenda." },
          { status: 409 }
        );
      }
    }

    // QUEM VENDE FORA MANDA NO PREÇO DELE (RN-056): os dois preços de peça
    // Jueri mudam LÁ — a sync devolveria o número de lá horas depois. Número
    // IGUAL passa em silêncio (a ficha manda todos os campos a cada
    // salvamento); número diferente é recusado com frase. O varejo de peça
    // Nuvemshop muda AQUI e vai para lá (RN-057, mais abaixo).
    const donoPreco = donoDoPreco({
      nuvemshopId: product.nuvemshopId,
      jueriId: product.jueriId,
      variants: product.variants,
    });
    for (const [campo, dono, atual, rotulo] of [
      ["wholesalePrice", donoPreco.atacado, product.wholesalePrice, "atacado"],
      ["retailPrice", donoPreco.varejo, product.retailPrice, "varejo"],
    ] as const) {
      const novo = data[campo];
      if (novo === undefined || !dono) continue;
      if (Math.abs(novo - atual) < 0.005) {
        delete data[campo];
        continue;
      }
      return NextResponse.json(
        {
          error: `O preço de ${rotulo} desta peça é do ${NOME_DO_DONO[dono]}: mude lá e sincronize. Aqui ele é só leitura.`,
        },
        { status: 400 }
      );
    }

    // RN-057: o varejo de peça Nuvemshop muda aqui E vai para lá (zero não)
    const decisaoVarejo = decidirVarejoParaNuvemshop(donoPreco, data.retailPrice, product.retailPrice);
    if (decisaoVarejo === "recusa-zero") {
      return NextResponse.json({ error: FRASE_VAREJO_ZERO_NUVEMSHOP }, { status: 400 });
    }
    let varejoVaiParaNuvemshop = decisaoVarejo === "manda";

    /**
     * RN-118 · PREÇO PRÓPRIO POR TAMANHO digitado na ficha. Conferido ANTES
     * de qualquer gravação, como o estoque:
     *  • peça do Jueri: os dois preços são de lá (RN-056) — recusa;
     *  • igual ao preço da peça (o que vai valer depois deste salvamento) não
     *    é preço próprio: grava nulo;
     *  • varejo de tamanho ligado à Nuvemshop vai para lá pela fila de sempre
     *    (RN-057), cada variação com o preço DELA.
     */
    const modeloDepois = {
      retailPrice: data.retailPrice ?? product.retailPrice,
      wholesalePrice: data.wholesalePrice ?? product.wholesalePrice,
    };
    const precosDeTamanho: {
      id: string;
      rotulo: string;
      data: { retailPrice?: number | null; wholesalePrice?: number | null };
      antes: { retailPrice: number | null; wholesalePrice: number | null };
    }[] = [];
    for (const vs of variantStocks ?? []) {
      if (vs.retailPrice === undefined && vs.wholesalePrice === undefined) continue;
      const variant = product.variants.find((v) => v.id === vs.id);
      if (!variant || removeVariantIds?.includes(variant.id)) continue;
      const muda: { retailPrice?: number | null; wholesalePrice?: number | null } = {};
      for (const campo of ["retailPrice", "wholesalePrice"] as const) {
        if (vs[campo] === undefined) continue;
        const novo = decidirPrecoProprio(vs[campo], modeloDepois[campo]);
        if (mudouPrecoProprio(variant[campo], novo)) muda[campo] = novo;
      }
      if (muda.retailPrice === undefined && muda.wholesalePrice === undefined) continue;
      if (product.jueriId) {
        return NextResponse.json(
          { error: "Os preços desta peça são do Jueri: mude lá e sincronize. Aqui eles são só leitura." },
          { status: 400 }
        );
      }
      if (muda.retailPrice !== undefined && variant.nuvemshopId) {
        // o tamanho que volta ao preço da peça manda o preço DA PEÇA para lá
        // — e a peça zerada não vai para a loja online (RN-057)
        if (!(precoDoTamanho(modeloDepois.retailPrice, muda.retailPrice) > 0)) {
          return NextResponse.json({ error: FRASE_VAREJO_ZERO_NUVEMSHOP }, { status: 400 });
        }
        varejoVaiParaNuvemshop = true;
      }
      precosDeTamanho.push({
        id: variant.id,
        rotulo: rotuloDaPeca({ ...variant, product }),
        data: muda,
        antes: { retailPrice: variant.retailPrice, wholesalePrice: variant.wholesalePrice },
      });
    }
    // ordem estável por id, a mesma do estoque logo abaixo: a reserva de
    // pedido trava variações sem passar pela trava do produto, e gravar em
    // ordens opostas é deadlock (achado da revisão)
    precosDeTamanho.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    // trocar o código do modelo: não pode bater com o de outro produto da loja
    if (data.sku !== undefined && data.sku !== product.sku) {
      const outro = await db.product.findFirst({
        where: { companyId: user.companyId, sku: data.sku, id: { not: product.id } },
        select: { id: true },
      });
      if (outro) {
        return NextResponse.json(
          { error: "Já existe um produto com este código" },
          { status: 409 }
        );
      }
    }

    /**
     * ESTOQUE DIGITADO passa pela porta única (RN-050) — e a conferência vem
     * ANTES de qualquer gravação (fotos inclusive: a capa antiga apagada não
     * volta). Variação vinculada à Nuvemshop/Jueri só chega aqui com número
     * se a tela for antiga ou alguém montou o pedido na mão — a tela nem
     * manda o estoque dela; aqui é a segunda tranca. Número IGUAL passa em
     * silêncio; `stock` ausente é "não mexi" (só SKU/cor).
     */
    // ordem estável por id: a reserva do pedido trava as variações em outra
    // ordem, e duas transações travando na ordem inversa é deadlock
    variantStocks?.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (variantStocks?.length) {
      for (const vs of variantStocks) {
        const variant = product.variants.find((v) => v.id === vs.id);
        if (!variant || vs.stock === undefined) continue;
        const decisao = decidirAjuste({
          dono: donoDoEstoque({ nuvemshopId: variant.nuvemshopId, product: { jueriId: product.jueriId } }),
          podeAjustar: true, // nesta tela ajusta quem edita o produto (régua de sempre)
          estoqueAtual: variant.stock,
          novoEstoque: vs.stock,
          motivo: MOTIVO_DA_TELA_PRODUTOS,
        });
        if (decisao.tipo === "RECUSADO") {
          const status = decisao.porque === "DONO_EXTERNO" ? 409 : 400;
          return NextResponse.json(
            { error: fraseDaRecusa(decisao, rotuloDaPeca({ ...variant, product })) },
            { status }
          );
        }
      }
    }

    /**
     * GRADE DE PEÇA VINCULADA NÃO SE MEXE AQUI (RN-050): remover variação da
     * Nuvemshop "não pega" (a sync recria com o número de lá, e o livro dela
     * some em cascata); acrescentar cor/tamanho num produto do Jueri cria uma
     * peça que ninguém sincroniza. E variação com peça RESERVADA em pedido que
     * ainda não é venda (orçamento, aguardando pagamento) não se apaga — o
     * pedido perderia a prova do que segurou. Pedido PAGO não trava.
     */
    if (removeVariantIds?.length) {
      const travadas = product.variants.filter(
        (v) => removeVariantIds.includes(v.id) && donoDoEstoque({ nuvemshopId: v.nuvemshopId, product })
      );
      if (travadas.length) {
        const v = travadas[0];
        return NextResponse.json(
          { error: `${rotuloDaPeca({ ...v, product })} é controlada pela ${NOME_DO_DONO[donoDoEstoque({ nuvemshopId: v.nuvemshopId, product })!]}. Remova lá e sincronize aqui.` },
          { status: 409 }
        );
      }
      // a trava por pedido (qual segura, se é venda ou não) é conferida
      // DENTRO da transação, com pedidos e variações travados — no começo dela
    }
    if (addVariants?.length && product.jueriId) {
      return NextResponse.json(
        { error: "Este produto é controlado pelo Jueri: cor e tamanho novos entram por lá." },
        { status: 409 }
      );
    }

    /**
     * TUDO NUMA TRANSAÇÃO SÓ (achado da revisão, 09/09/2026): fotos, grade,
     * estoque e os dados do produto. Antes cada passo gravava por conta
     * própria, e uma recusa no meio (corrida de estoque na 3ª linha da
     * grade) deixava a ficha pela metade — duas linhas novas, uma velha,
     * nome e preço antigos, e a foto de capa já apagada.
     */
    const { salvo: updated, aviso: avisoDaRemocao } = await db.$transaction(
      async (tx) => {
        // RN-118: a ficha entra na fila do PRODUTO antes de tocar nas
        // variações — a mesma ordem do reajuste em lote e da conciliação de
        // preço da sincronização (produto, depois variações). Em ordens
        // diferentes, uma segurava a variação esperando o produto e a outra o
        // contrário, e o banco derrubava uma das duas
        await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} FOR UPDATE`;
        // RN-050: a conferência de quem segura a variação vem ANTES de
        // qualquer escrita — a recusa não joga fora fotos já gravadas
        let aviso: string | null = null;
        if (removeVariantIds?.length) {
          const r = await conferirRemocaoDeVariacoes(
            tx,
            user,
            product,
            removeVariantIds,
            (variantStocks ?? []).map((vs) => vs.id).filter((vid) => product.variants.some((v) => v.id === vid))
          );
          if ("recusa" in r) throw new RecusaDaGrade(409, r.recusa);
          aviso = r.aviso;
        }
        // galeria completa: a lista enviada É o estado final, na ordem final
        // (posição 0 = capa). Fotos existentes chegam por id e só têm a ordem
        // atualizada — o conteúdo não muda, então o cache imutável de
        // /api/img/<id> continua válido. Fotos fora da lista são removidas.
        if (imageList) {
          const keepIds = imageList.flatMap((e) => (e.id ? [e.id] : []));
          await tx.productImage.deleteMany({
            where: { productId: product.id, id: { notIn: keepIds } },
          });
          for (let i = 0; i < imageList.length; i++) {
            const e = imageList[i];
            if (e.id) {
              await tx.productImage.updateMany({
                where: { id: e.id, productId: product.id },
                data: {
                  order: i,
                  ...(e.color !== undefined ? { color: e.color } : {}),
                  ...(e.enquadramento !== undefined
                    ? { enquadramento: e.enquadramento === null ? Prisma.DbNull : e.enquadramento }
                    : {}),
                },
              });
            } else if (e.url) {
              await tx.productImage.create({
                data: {
                  productId: product.id,
                  url: e.url,
                  order: i,
                  color: e.color ?? null,
                  enquadramento: e.enquadramento ?? undefined,
                },
              });
            }
          }
        } else if (imageUrl) {
          // legado: troca da foto principal — apaga e recria para nascer com id
          // NOVO (/api/img/<id> usa cache imutável; foto nova pede URL nova)
          const first = product.images[0];
          if (first) {
            await tx.productImage.delete({ where: { id: first.id } });
          }
          await tx.productImage.create({
            data: { productId: product.id, url: imageUrl, order: 0 },
          });
        }

        // grade: SKU, cor e estoque por variação
        if (variantStocks?.length) {
          for (const vs of variantStocks) {
            const variant = product.variants.find((v) => v.id === vs.id);
            if (!variant) continue;
            // SKU da variação (vínculo com a loja online) — atualiza se mudou
            if (vs.sku !== undefined && (vs.sku ?? null) !== variant.sku) {
              await tx.productVariant.update({
                where: { id: variant.id },
                data: { sku: vs.sku },
              });
            }
            // COR da variação: renomear direto na peça (o catálogo lê daqui).
            // Se já existir a mesma cor+tamanho, ignora — a grade não pode ter
            // duas linhas iguais.
            if (vs.color && vs.color !== variant.color) {
              const jaTem = product.variants.some(
                (o) => o.id !== variant.id && o.color === vs.color && o.size === variant.size
              );
              if (!jaTem) {
                await tx.productVariant.update({
                  where: { id: variant.id },
                  data: { color: vs.color },
                });
                await tx.inventoryMovement.create({
                  data: {
                    companyId: user.companyId,
                    variantId: variant.id,
                    type: "AJUSTE",
                    quantity: 0,
                    reason: `Cor alterada por ${user.name} (${variant.color} → ${vs.color})`,
                  },
                });
              }
            }
            if (vs.stock === undefined || variant.stock === vs.stock) continue;
            // a porta única grava número + linha do livro juntos, condicional
            // ao número que a tela viu (RN-050)
            const r = await ajustarEstoqueDentro(tx, {
              user,
              podeAjustar: true,
              variantId: variant.id,
              novoEstoque: vs.stock,
              estoqueVisto: vs.visto,
              motivo: MOTIVO_DA_TELA_PRODUTOS,
            });
            if (!r.ok) throw new RecusaDaGrade(r.status, r.error);
          }
        }

        // RN-118: preço próprio por tamanho, sob a trava do produto (acima),
        // com registro de quem mudou e o que havia
        if (precosDeTamanho.length) {
          for (const p of precosDeTamanho) {
            await tx.productVariant.update({ where: { id: p.id }, data: p.data });
          }
          await tx.commEvent.create({
            data: {
              companyId: user.companyId,
              direction: "OUT",
              type: "produtos.preco-de-tamanho",
              status: "OK",
              payload: JSON.stringify({
                por: { id: user.id, nome: user.name },
                produto: { id: product.id, nome: product.name },
                tamanhos: precosDeTamanho.map((p) => ({ id: p.id, peca: p.rotulo, antes: p.antes, depois: p.data })),
              }),
            },
          });
        }

        // novas combinações da grade
        if (addVariants?.length) {
          // RN-118: a variação nova herda o preço próprio do TAMANHO dela
          // (lido depois das mudanças deste mesmo salvamento)
          const irmas = await tx.productVariant.findMany({
            where: { productId: product.id },
            select: { size: true, retailPrice: true, wholesalePrice: true },
          });
          for (const v of addVariants) {
            const created = await tx.productVariant.upsert({
              where: {
                productId_color_size: {
                  productId: product.id,
                  color: v.color.trim(),
                  size: v.size.trim(),
                },
              },
              update: {},
              create: {
                productId: product.id,
                color: v.color.trim(),
                size: v.size.trim(),
                stock: v.stock,
                ...precoHerdadoDoTamanho(irmas, v.size),
              },
            });
            if (v.stock > 0) {
              await tx.inventoryMovement.create({
                data: {
                  companyId: user.companyId,
                  variantId: created.id,
                  type: "ENTRADA",
                  quantity: v.stock,
                  reason: `Nova variação por ${user.name}`,
                },
              });
            }
          }
        }

        // remoção de variações da grade (a conferência já rodou no começo)
        if (removeVariantIds?.length) {
          await tx.productVariant.deleteMany({
            where: { id: { in: removeVariantIds }, productId: product.id },
          });
        }

        const salvo = await tx.product.update({ where: { id }, data });
        // RN-057: varejo novo em peça Nuvemshop entra na fila de envio na
        // MESMA transação — e só quando de fato mudou
        if (varejoVaiParaNuvemshop) await marcarPrecoPendente(user.companyId, [product.id], tx);
        return { salvo, aviso };
      },
      // fotos em data-URL pesam: a transação ganha folga acima dos 5s padrão
      { timeout: 30_000 }
    );
    if (varejoVaiParaNuvemshop) espelharPrecoSemQuebrar(user.companyId, [product.id]);
    // pedido em aberto que tinha a peça removida: quem removeu fica sabendo
    return NextResponse.json(avisoDaRemocao ? { ...updated, avisoDaRemocao } : updated);
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    if (e instanceof RecusaDaGrade)
      return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

/** Remove o produto do catálogo (itens de pedidos antigos ficam preservados). */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const product = await db.product.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!product) {
      return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
    }
    await db.product.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AuthError)
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    throw e;
  }
}
