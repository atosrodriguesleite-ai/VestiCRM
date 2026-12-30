/**
 * A NOTA FISCAL DE TECIDO VIRA ESTOQUE DE TECIDO (RN-122) — a parte com banco.
 * A regra pura (leitura do XML, sugestão, valor do quilo) mora em
 * `nota-de-tecido-regra.ts`.
 *
 * Dois passos, e nos DOIS quem lê a nota é o servidor: a prévia não grava
 * nada; o lançamento relê o MESMO XML — a tela só diz, por linha, qual
 * tecido, qual cor e (quando a linha não é em kg) quantos quilos.
 */

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { TETO_DE_PARTES, partesIguais } from "@/lib/producao/tecido-do-corte";
import {
  CORES_COMUNS,
  lerNotaDeTecido,
  limpo,
  precoPorKg,
  sugerirLinha,
  nomesDoMesmoArtigo,
  type ItemDaNota,
  type NotaDeTecido,
  type Sugestao,
} from "./nota-de-tecido-regra";

export type Quem = { id: string; name: string; companyId: string };

export type PreviaDaNota = {
  nota: Omit<NotaDeTecido, "itens">;
  /** já lançada nesta loja (com quando e por quem) — a tela não deixa lançar de novo */
  jaLancada: { em: string; por: string | null } | null;
  /**
   * Outra nota do MESMO fornecedor, já lançada, com os mesmos quilos: pode
   * ser a mesma mercadoria com outra chave (venda × remessa). Só avisa.
   */
  parecidaCom: { numero: string; em: string } | null;
  itens: (ItemDaNota & { sugestao: Sugestao; precoPorKg: number | null })[];
  tecidos: { id: string; name: string }[];
};

export type Falha = { ok: false; status: number; frase: string };

async function coresDaLoja(companyId: string): Promise<string[]> {
  const [rolos, variacoes] = await Promise.all([
    db.fabricRoll.findMany({
      where: { fabric: { companyId } },
      select: { color: true },
      distinct: ["color"],
      take: 300,
    }),
    db.productVariant.findMany({
      where: { product: { companyId } },
      select: { color: true },
      distinct: ["color"],
      take: 500,
    }),
  ]);
  return [...rolos.map((r) => r.color), ...variacoes.map((v) => v.color), ...CORES_COMUNS];
}

export async function previaDaNota(
  companyId: string,
  xml: string
): Promise<{ ok: true; previa: PreviaDaNota } | Falha> {
  const lida = lerNotaDeTecido(xml);
  if (!lida.ok) return { ok: false, status: 400, frase: lida.frase };
  const { itens, ...nota } = lida.nota;
  const [tecidos, memorias, cores, ja, doFornecedor] = await Promise.all([
    db.fabric.findMany({
      where: { companyId },
      select: { id: true, name: true, active: true },
      orderBy: { name: "asc" },
    }),
    db.fabricAlias.findMany({
      where: { companyId, supplierCnpj: nota.emitente.cnpj },
      select: { productCode: true, fabricId: true, color: true, description: true },
      // as mais recentes primeiro: o reconhecimento pelo nome olha as últimas
      orderBy: { updatedAt: "desc" },
    }),
    coresDaLoja(companyId),
    db.fabricInvoice.findUnique({
      where: { companyId_chave: { companyId, chave: nota.chave } },
      select: { createdAt: true, createdBy: true },
    }),
    db.fabricInvoice.findMany({
      where: { companyId, supplierCnpj: nota.emitente.cnpj, chave: { not: nota.chave } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { numero: true, createdAt: true, rolls: { select: { weightKg: true } } },
    }),
  ]);
  // os quilos desta nota (só as linhas em kg) contra os de cada nota já lançada
  const quilos = itens.reduce((a, i) => a + (i.emKg ? i.quantidade : 0), 0);
  const gemea =
    quilos > 0
      ? doFornecedor.find(
          (n) => Math.abs(n.rolls.reduce((a, r) => a + r.weightKg, 0) - quilos) < 0.005
        )
      : undefined;
  const sugestoes = itens.map((i) => sugerirLinha(i, memorias, tecidos, cores));
  // um tecido, várias cores (RN-123): as linhas do mesmo artigo ganham o
  // MESMO nome sugerido — o reconhecido (pelo código ou pelo nome) fica fora
  const novas = sugestoes
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s.origem !== "lembrado" && s.origem !== "pelo-nome");
  nomesDoMesmoArtigo(novas.map(({ s }) => s.ficha)).forEach((nome, k) => {
    if (nome) novas[k].s.ficha = { ...novas[k].s.ficha, name: nome };
  });
  return {
    ok: true,
    previa: {
      nota,
      jaLancada: ja ? { em: ja.createdAt.toISOString(), por: ja.createdBy } : null,
      parecidaCom: gemea ? { numero: gemea.numero, em: gemea.createdAt.toISOString() } : null,
      itens: itens.map((i, k) => ({
        ...i,
        sugestao: sugestoes[k],
        precoPorKg: i.emKg ? precoPorKg(i.valorTotal, i.quantidade) : null,
      })),
      tecidos: tecidos.filter((t) => t.active).map((t) => ({ id: t.id, name: t.name })),
    },
  };
}

export type EscolhaDaLinha = {
  n: number;
  /** tecido que já existe… */
  fabricId?: string | null;
  /** …ou um novo (linhas com o mesmo nome viram UM tecido) */
  novo?: {
    name: string;
    widthM: number;
    yieldMPerKg: number;
    grammage?: number | null;
    composition?: string | null;
  } | null;
  color: string;
  /** só vale quando a linha da nota NÃO é em kg */
  kg?: number | null;
  /**
   * quantos rolos FÍSICOS vieram nesta linha (RN-124). A nota só diz os
   * quilos; os quilos são divididos por igual entre eles. Sem dizer, é 1.
   */
  rolos?: number | null;
};

export type Lancado = {
  ok: true;
  notaId: string;
  rolos: { tecido: string; cor: string; kg: number; precoPorKg: number }[];
  tecidosCriados: string[];
};

/** teto de um lote: nota de tecido não traz mais que isso numa linha */
const TETO_KG = 100_000;

export async function lancarNota(
  quem: Quem,
  xml: string,
  escolhas: EscolhaDaLinha[]
): Promise<Lancado | Falha> {
  const lida = lerNotaDeTecido(xml);
  if (!lida.ok) return { ok: false, status: 400, frase: lida.frase };
  const nota = lida.nota;
  const { companyId } = quem;
  if (escolhas.length === 0)
    return { ok: false, status: 400, frase: "Escolha ao menos uma linha da nota para lançar." };
  if (new Set(escolhas.map((e) => e.n)).size !== escolhas.length)
    return { ok: false, status: 400, frase: "A mesma linha da nota veio duas vezes." };

  // confere TUDO antes de gravar qualquer coisa — nada fica pela metade
  const prontas: {
    item: ItemDaNota;
    escolha: EscolhaDaLinha;
    kg: number;
    cor: string;
  }[] = [];
  for (const e of escolhas) {
    const item = nota.itens.find((i) => i.n === e.n);
    if (!item)
      return { ok: false, status: 400, frase: `A linha ${e.n} não existe nesta nota.` };
    const cor = (e.color ?? "").replace(/\s+/g, " ").trim();
    if (!cor || cor.length > 60)
      return { ok: false, status: 400, frase: `Diga a cor do tecido da linha ${e.n}.` };
    // os quilos da linha em kg são os DA NOTA; a tela não muda esse número
    const kg = item.emKg ? item.quantidade : Number(e.kg);
    if (!(kg > 0) || kg > TETO_KG)
      return {
        ok: false,
        status: 400,
        frase: `A linha ${e.n} é vendida em "${item.unidade || "?"}", não em quilos — informe quantos quilos chegaram.`,
      };
    if (!e.fabricId) {
      const n = e.novo;
      if (
        !n ||
        !n.name?.trim() ||
        n.name.trim().length > 80 ||
        !(n.widthM > 0 && n.widthM <= 10) ||
        !(n.yieldMPerKg > 0 && n.yieldMPerKg <= 100)
      )
        return {
          ok: false,
          status: 400,
          frase: `Na linha ${e.n}, escolha um tecido ou preencha nome, largura e rendimento do tecido novo.`,
        };
    }
    prontas.push({ item, escolha: e, kg, cor });
  }

  try {
    const feito = await db.$transaction(async (tx) => {
      const daLoja = await tx.fabric.findMany({
        where: { companyId },
        select: { id: true, name: true, active: true },
      });
      const porId = new Map(daLoja.map((f) => [f.id, f]));
      const porNome = new Map(daLoja.map((f) => [limpo(f.name), f]));

      // a trava da nota em dobro: o único (loja, chave) derruba a segunda
      const nf = await tx.fabricInvoice.create({
        data: {
          companyId,
          chave: nota.chave,
          numero: nota.numero,
          serie: nota.serie || null,
          supplierName: nota.emitente.nome.slice(0, 160),
          supplierCnpj: nota.emitente.cnpj,
          issuedAt: nota.emitidaEm ? new Date(`${nota.emitidaEm}T12:00:00Z`) : null,
          total: nota.valorTotal,
          createdBy: quem.name,
        },
      });

      const rolos: Lancado["rolos"] = [];
      const tecidosCriados: string[] = [];
      for (const { item, escolha, kg, cor } of prontas) {
        let tecido = escolha.fabricId ? porId.get(escolha.fabricId) : undefined;
        if (escolha.fabricId && !tecido) throw new Recusa(`O tecido da linha ${item.n} não existe mais.`);
        // desativado não recebe rolo: ele não aparece nos Cortes, e o tecido
        // ficaria parado onde ninguém vê
        if (tecido && !tecido.active)
          throw new Recusa(
            `O tecido "${tecido.name}" (linha ${item.n}) está desativado. Reative-o ou escolha outro.`
          );
        if (!tecido) {
          const n = escolha.novo!;
          const nome = n.name.replace(/\s+/g, " ").trim();
          // mesmo nome (sem acento e caixa) = o MESMO tecido, desta nota ou da loja
          tecido = porNome.get(limpo(nome));
          // o tecido novo com o nome de um desativado: é ele, e volta a valer
          if (tecido && !tecido.active) {
            await tx.fabric.update({ where: { id: tecido.id }, data: { active: true } });
            tecido.active = true;
          }
          if (!tecido) {
            tecido = await tx.fabric.create({
              data: {
                companyId,
                name: nome,
                supplier: nota.emitente.nome.slice(0, 80),
                widthM: n.widthM,
                yieldMPerKg: n.yieldMPerKg,
                grammage: n.grammage && n.grammage > 0 ? Math.round(n.grammage) : null,
                composition: n.composition?.trim().slice(0, 120) || null,
              },
              select: { id: true, name: true, active: true },
            });
            porNome.set(limpo(nome), tecido);
            porId.set(tecido.id, tecido);
            tecidosCriados.push(tecido.name);
          }
        }
        const preco = precoPorKg(item.valorTotal, kg);
        // um rolo do sistema para cada rolo FÍSICO (RN-124): na mesa de corte
        // se conta em rolos, e é o rolo que o corte baixa
        const quantos = Math.min(TETO_DE_PARTES, Math.max(1, Math.floor(escolha.rolos ?? 1)));
        const pesos = partesIguais(kg, quantos).filter((p) => p > 0);
        await tx.fabricRoll.createMany({
          data: pesos.map((p) => ({
            fabricId: tecido.id,
            color: cor,
            lotCode: `NF ${nota.numero}`.slice(0, 60),
            weightKg: p,
            remainingKg: p,
            pricePerKg: preco,
            notes: item.descricao.slice(0, 500),
            invoiceId: nf.id,
          })),
        });
        // a memória: da próxima vez este código do fornecedor já vem escolhido
        if (item.codigo) {
          const dados = {
            fabricId: tecido.id,
            color: cor,
            description: item.descricao.slice(0, 300),
          };
          await tx.fabricAlias.upsert({
            where: {
              companyId_supplierCnpj_productCode: {
                companyId,
                supplierCnpj: nota.emitente.cnpj,
                productCode: item.codigo,
              },
            },
            create: {
              companyId,
              supplierCnpj: nota.emitente.cnpj,
              productCode: item.codigo,
              ...dados,
            },
            update: dados,
          });
        }
        rolos.push({ tecido: tecido.name, cor, kg, precoPorKg: preco });
      }

      await tx.commEvent.create({
        data: {
          companyId,
          direction: "OUT",
          type: "producao.nota-de-tecido",
          status: "OK",
          payload: JSON.stringify({
            por: { id: quem.id, nome: quem.name },
            nota: { numero: nota.numero, chave: nota.chave, fornecedor: nota.emitente.nome },
            rolos,
            tecidosCriados,
          }),
        },
      });
      return { notaId: nf.id, rolos, tecidosCriados };
    });
    return { ok: true, ...feito };
  } catch (e) {
    if (e instanceof Recusa) return { ok: false, status: 409, frase: e.message };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      return {
        ok: false,
        status: 409,
        frase: `A nota ${nota.numero} já foi lançada no estoque de tecidos. Para lançar de novo, desfaça o lançamento anterior.`,
      };
    throw e;
  }
}

class Recusa extends Error {}

/**
 * DESFAZER o lançamento de uma nota: apaga os rolos que ela trouxe e a nota —
 * só se NENHUM deles foi usado em corte (o que já foi cortado é história, e o
 * custo do corte saiu daquele rolo).
 */
export async function desfazerNota(
  quem: Quem,
  notaId: string
): Promise<{ ok: true; rolos: number } | Falha> {
  try {
    const n = await db.$transaction(async (tx) => {
      const nf = await tx.fabricInvoice.findFirst({
        where: { id: notaId, companyId: quem.companyId },
        include: {
          rolls: {
            select: {
              id: true,
              color: true,
              fabricId: true,
              notes: true,
              weightKg: true,
              remainingKg: true,
              fabric: { select: { name: true } },
              _count: { select: { cutRolls: true } },
            },
          },
        },
      });
      if (!nf) throw new Recusa("Nota não encontrada.");
      const usado = nf.rolls.find(
        (r) => r._count.cutRolls > 0 || Math.abs(r.weightKg - r.remainingKg) > 0.0005
      );
      if (usado)
        throw new Recusa(
          `O tecido ${usado.fabric.name} · ${usado.color} desta nota já foi usado em corte — o lançamento não pode mais ser desfeito. Corrija o rolo na lista, se preciso.`
        );
      await tx.fabricRoll.deleteMany({ where: { invoiceId: nf.id } });
      // O QUE A NOTA ENSINOU SAI COM ELA (achado da revisão): desfazer é o
      // conserto de quem lançou errado, e a memória que ficasse seguiria
      // preenchendo — e, pelo nome, ensinando outros códigos. Fica só a que
      // outro rolo de nota deste fornecedor ainda confirma (mesmo tecido, cor
      // e descrição).
      const vistos = new Set<string>();
      for (const r of nf.rolls) {
        const descricao = (r.notes ?? "").slice(0, 300);
        const chave = `${r.fabricId}|${r.color}|${descricao}`;
        if (!descricao || vistos.has(chave)) continue;
        vistos.add(chave);
        const confirma = await tx.fabricRoll.count({
          where: {
            fabricId: r.fabricId,
            color: r.color,
            notes: r.notes,
            invoice: { companyId: quem.companyId, supplierCnpj: nf.supplierCnpj },
          },
        });
        if (confirma > 0) continue;
        await tx.fabricAlias.deleteMany({
          where: {
            companyId: quem.companyId,
            supplierCnpj: nf.supplierCnpj,
            fabricId: r.fabricId,
            color: r.color,
            description: descricao,
          },
        });
      }
      await tx.fabricInvoice.delete({ where: { id: nf.id } });
      await tx.commEvent.create({
        data: {
          companyId: quem.companyId,
          direction: "OUT",
          type: "producao.nota-de-tecido-desfeita",
          status: "OK",
          payload: JSON.stringify({
            por: { id: quem.id, nome: quem.name },
            nota: { numero: nf.numero, chave: nf.chave, fornecedor: nf.supplierName },
            rolos: nf.rolls.length,
          }),
        },
      });
      return nf.rolls.length;
    });
    return { ok: true, rolos: n };
  } catch (e) {
    if (e instanceof Recusa) return { ok: false, status: 409, frase: e.message };
    // um corte pegou o rolo no mesmo instante: a chave do banco segura
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003")
      return {
        ok: false,
        status: 409,
        frase: "Um rolo desta nota acabou de ser usado em um corte — o lançamento não pode mais ser desfeito.",
      };
    throw e;
  }
}
