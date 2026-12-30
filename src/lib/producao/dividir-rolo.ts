import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { TETO_DE_PARTES, partesIguais } from "@/lib/producao/tecido-do-corte";

/**
 * DIVIDIR UM ROLO EM ROLOS (RN-124): a nota fiscal traz os quilos de uma cor
 * numa linha só, e o sistema gravava UM rolo — mas na prateleira são dois ou
 * três. Dividir troca o rolo por N rolos iguais (mesma cor, lote, nota, preço
 * e data), com a soma dos quilos exata. Só o rolo que NUNCA entrou em corte
 * se divide: depois disso o que resta já não é "N rolos iguais".
 */

export type ResultadoDeDividir =
  | { ok: true; rolos: number }
  | { ok: false; status: number; frase: string };

class Recusa extends Error {}

export async function dividirRolo(
  companyId: string,
  rollId: string,
  partes: number
): Promise<ResultadoDeDividir> {
  const n = Math.floor(partes);
  if (!(n >= 2) || n > TETO_DE_PARTES)
    return { ok: false, status: 400, frase: `Diga em quantos rolos dividir (de 2 a ${TETO_DE_PARTES}).` };
  try {
    await db.$transaction(async (tx) => {
      // trava o rolo: um corte que o pegue no mesmo instante espera
      const travado = await tx.$queryRaw<{ id: string }[]>`
        SELECT r."id" FROM "FabricRoll" r JOIN "Fabric" f ON f."id" = r."fabricId"
        WHERE r."id" = ${rollId} AND f."companyId" = ${companyId} FOR UPDATE OF r`;
      if (travado.length === 0) throw new Recusa("Rolo não encontrado.");
      const rolo = await tx.fabricRoll.findUniqueOrThrow({
        where: { id: rollId },
        include: { _count: { select: { cutRolls: true } } },
      });
      if (rolo._count.cutRolls > 0 || Math.abs(rolo.weightKg - rolo.remainingKg) > 0.0005)
        throw new Recusa("Este rolo já entrou em corte — não dá mais para dividir em rolos iguais.");
      const pesos = partesIguais(rolo.weightKg, n);
      if (pesos.some((p) => !(p > 0))) throw new Recusa("O rolo é pequeno demais para dividir em tantos.");
      // o primeiro pedaço fica no rolo que já existe (o id não muda)
      await tx.fabricRoll.update({
        where: { id: rolo.id },
        data: { weightKg: pesos[0], remainingKg: pesos[0] },
      });
      await tx.fabricRoll.createMany({
        data: pesos.slice(1).map((p) => ({
          fabricId: rolo.fabricId,
          color: rolo.color,
          lotCode: rolo.lotCode,
          weightKg: p,
          remainingKg: p,
          pricePerKg: rolo.pricePerKg,
          arrivedAt: rolo.arrivedAt,
          notes: rolo.notes,
          invoiceId: rolo.invoiceId,
        })),
      });
    });
    return { ok: true, rolos: n };
  } catch (e) {
    if (e instanceof Recusa) return { ok: false, status: 409, frase: e.message };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025")
      return { ok: false, status: 404, frase: "Rolo não encontrado." };
    throw e;
  }
}
