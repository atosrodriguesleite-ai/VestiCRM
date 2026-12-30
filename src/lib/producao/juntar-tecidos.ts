import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { limpo } from "@/lib/producao/nota-de-tecido-regra";

/**
 * JUNTAR TECIDOS (RN-123): a nota fiscal de um fornecedor que escreve a cor
 * dentro do nome do produto criava um tecido por cor ("… OHANA PAC", "…
 * RUBY WINE PAC") quando todos são o MESMO tecido. Juntar leva os rolos e a
 * memória do fornecedor para o tecido que fica, dá o nome novo e apaga os
 * que sobraram vazios. Nenhum rolo muda de cor, peso ou preço, e os cortes
 * já feitos seguem apontando para os mesmos rolos.
 */

export type Quem = { id: string; name: string; companyId: string };

export type ResultadoDeJuntar =
  | { ok: true; tecido: { id: string; name: string }; juntados: number; rolos: number }
  | { ok: false; status: number; frase: string };

class Recusa extends Error {}

export async function juntarTecidos(
  quem: Quem,
  entrada: { ficaId: string; outrosIds: string[]; nome: string }
): Promise<ResultadoDeJuntar> {
  const nome = entrada.nome.replace(/\s+/g, " ").trim().slice(0, 80);
  const outros = [...new Set(entrada.outrosIds)].filter((id) => id !== entrada.ficaId);
  if (!nome) return { ok: false, status: 400, frase: "Diga o nome do tecido que fica." };
  if (outros.length === 0)
    return { ok: false, status: 400, frase: "Escolha pelo menos dois tecidos para juntar." };
  if (outros.length > 60)
    return { ok: false, status: 400, frase: "Junte no máximo 60 tecidos por vez." };
  try {
    const r = await db.$transaction(async (tx) => {
      // tudo conferido dentro da transação, pela loja de quem pediu (RN-013)
      const achados = await tx.fabric.findMany({
        where: { id: { in: [entrada.ficaId, ...outros] }, companyId: quem.companyId },
        select: { id: true, name: true },
      });
      if (achados.length !== outros.length + 1)
        throw new Recusa("Um dos tecidos não existe mais. Recarregue a tela e tente de novo.");
      // TRAVA os tecidos (achado da revisão): o rolo de uma nota lançada no
      // mesmo instante precisa da linha do tecido para nascer; travada, o
      // lançamento ESPERA o juntar terminar e falha, em vez de o rolo nascer
      // num tecido que vai ser apagado e sumir com ele (cascata).
      await tx.$queryRaw`SELECT "id" FROM "Fabric" WHERE "id" IN (${Prisma.join([entrada.ficaId, ...outros])}) AND "companyId" = ${quem.companyId} ORDER BY "id" FOR UPDATE`;
      // dois tecidos com o mesmo nome são indistinguíveis no corte (achado
      // da revisão): o nome que já é de OUTRO tecido, fora dos marcados, recusa
      const xara = await tx.fabric.findMany({
        where: { companyId: quem.companyId, id: { notIn: [entrada.ficaId, ...outros] } },
        select: { name: true },
      });
      if (xara.some((f) => limpo(f.name) === limpo(nome)))
        throw new Recusa(`Já existe outro tecido chamado "${nome}". Marque-o também para juntar tudo nele, ou use outro nome.`);
      const rolos = await tx.fabricRoll.updateMany({
        where: { fabricId: { in: outros }, fabric: { companyId: quem.companyId } },
        data: { fabricId: entrada.ficaId },
      });
      await tx.fabricAlias.updateMany({
        where: { companyId: quem.companyId, fabricId: { in: outros } },
        data: { fabricId: entrada.ficaId },
      });
      // só apaga o que ficou VAZIO: rolo que entrasse no meio não vai junto
      const sobrou = await tx.fabricRoll.count({ where: { fabricId: { in: outros } } });
      if (sobrou > 0) throw new Recusa("Entrou tecido novo enquanto você juntava. Tente de novo.");
      await tx.fabric.deleteMany({ where: { id: { in: outros }, companyId: quem.companyId } });
      await tx.fabric.update({ where: { id: entrada.ficaId }, data: { name: nome, active: true } });
      await tx.commEvent.create({
        data: {
          companyId: quem.companyId,
          direction: "OUT",
          type: "producao.tecidos-juntados",
          status: "OK",
          payload: JSON.stringify({
            por: { id: quem.id, nome: quem.name },
            ficou: { id: entrada.ficaId, nome },
            juntados: achados.map((a) => a.name).slice(0, 80),
            rolosMovidos: rolos.count,
          }),
        },
      });
      return rolos.count;
    });
    return { ok: true, tecido: { id: entrada.ficaId, name: nome }, juntados: outros.length, rolos: r };
  } catch (e) {
    if (e instanceof Recusa) return { ok: false, status: 409, frase: e.message };
    throw e;
  }
}
