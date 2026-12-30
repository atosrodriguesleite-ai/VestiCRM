/**
 * PROVA DE PONTA A PONTA — um tecido, várias cores (RN-123), contra o
 * Postgres local, pelo motor de verdade.
 *
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" npx tsx scripts/e2e-tecido-do-corte.ts
 *
 * Confere: a nota com a cor do fornecedor dentro do nome sugere UM nome para
 * as linhas do mesmo artigo e cria UM tecido; juntar os tecidos que já
 * nasceram separados leva rolos e memória, sem mexer em cor, peso, preço nem
 * nos cortes já feitos; tecido de outra loja não entra; e a lista do corte
 * sai por tecido × cor, repartindo do rolo mais antigo. Cria as próprias
 * lojas e as apaga no fim.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/lib/db";
import { lancarNota, previaDaNota } from "@/lib/producao/nota-de-tecido";
import { juntarTecidos } from "@/lib/producao/juntar-tecidos";
import { rolosDoCorte, tecidosComSaldo } from "@/lib/producao/tecido-do-corte";

const conferir = (cond: boolean, t: string) => {
  console.log(`  ${cond ? "✅" : "❌"} ${t}`);
  if (!cond) process.exitCode = 1;
};
const amostra = readFileSync(join(process.cwd(), "scripts/amostras/nota-de-tecido.xml"), "utf8");
/** a nota como a do dono: a cor do fornecedor dentro do nome, em dois moldes */
const nota = (chave: string, numero: string) =>
  amostra
    .replaceAll("42261281303463000477550030005558411065546780", chave)
    .replace("<nNF>555841</nNF>", `<nNF>${numero}</nNF>`)
    .replace("VIVA LIGHT LISO 0001 BRANCO PAC TECIDOS DE MALHA", "VIVA LIGHT LISO TECIDOS DE MALHA RUBY WINE PAC")
    .replace("VIVA LIGHT LISO 0005 PRETO PAC TECIDOS DE MALHA", "VIVA LIGHT LISO CACTO PAC TECIDOS DE MALHA");

async function main() {
  const marca = Date.now();
  const loja = await db.company.create({ data: { name: `Corte ${marca}`, slug: `cor-${marca}`, whatsapp: "5511999990000" } });
  const vizinha = await db.company.create({ data: { name: `Vizinha ${marca}`, slug: `corviz-${marca}`, whatsapp: "5511999990001" } });
  const quem = { id: "u1", name: "Fulana", companyId: loja.id };
  try {
    const daVizinha = await db.fabric.create({
      data: { companyId: vizinha.id, name: "VIVA LIGHT LISO OUTRA LOJA", widthM: 1.6, yieldMPerKg: 2.4 },
    });
    await db.fabricRoll.create({ data: { fabricId: daVizinha.id, color: "Vinho", weightKg: 9, remainingKg: 9, pricePerKg: 40 } });

    console.log("1) a nota como ela nascia: um tecido por cor");
    const xml1 = nota("42270181303463000477550030005600001065546701", "560000");
    const p1 = await previaDaNota(loja.id, xml1);
    conferir(p1.ok && p1.previa.itens.every((i) => i.sugestao.ficha.name === "VIVA LIGHT LISO"), "as duas linhas vêm com o MESMO nome sugerido: VIVA LIGHT LISO");
    // o estado de quem lançou ANTES do conserto: cada linha com o nome inteiro
    const f = { widthM: 1.6, yieldMPerKg: 2.4, grammage: 260, composition: "92% POLIAMIDA+8% ELASTANO" };
    const l1 = await lancarNota(quem, xml1, [
      { n: 1, novo: { ...f, name: "VIVA LIGHT LISO TECIDOS DE MALHA RUBY WINE PAC" }, color: "Vinho" },
      { n: 2, novo: { ...f, name: "VIVA LIGHT LISO CACTO PAC TECIDOS DE MALHA" }, color: "Verde Militar" },
    ]);
    conferir(l1.ok && (await db.fabric.count({ where: { companyId: loja.id } })) === 2, "lançada do jeito antigo: DOIS tecidos, um por cor");
    const antes = await db.fabricRoll.findMany({ where: { fabric: { companyId: loja.id } }, orderBy: { color: "asc" } });
    // um corte já feito com o rolo do vinho
    const vinho = antes.find((r) => r.color === "Vinho")!;
    const corte = await db.cutTicket.create({ data: { companyId: loja.id, code: 1, plannedKg: 5 } });
    await db.cutRoll.create({ data: { cutId: corte.id, rollId: vinho.id, plannedKg: 5 } });
    await db.fabricRoll.update({ where: { id: vinho.id }, data: { remainingKg: { decrement: 5 } } });

    console.log("2) juntar — tecido de outra loja não entra");
    const tecidos = await db.fabric.findMany({ where: { companyId: loja.id }, orderBy: { name: "asc" } });
    const invasao = await juntarTecidos(quem, { ficaId: tecidos[0].id, outrosIds: [tecidos[1].id, daVizinha.id], nome: "Viva Light Liso" });
    conferir(!invasao.ok && invasao.status === 409, "com um tecido da loja vizinha na lista: recusado");
    conferir((await db.fabric.count({ where: { companyId: loja.id } })) === 2 && (await db.fabricRoll.count({ where: { fabricId: daVizinha.id } })) === 1, "e nada mudou, aqui nem lá");
    const daFora = await juntarTecidos({ ...quem, companyId: vizinha.id }, { ficaId: daVizinha.id, outrosIds: [tecidos[0].id], nome: "Roubo" });
    conferir(!daFora.ok && (await db.fabric.count({ where: { companyId: loja.id } })) === 2, "a loja vizinha não consegue puxar tecido daqui");
    const sozinho = await juntarTecidos(quem, { ficaId: tecidos[0].id, outrosIds: [tecidos[0].id], nome: "X" });
    conferir(!sozinho.ok && sozinho.status === 400, "um tecido só não se junta");

    console.log("3) juntar de verdade");
    const j = await juntarTecidos(quem, { ficaId: tecidos[0].id, outrosIds: [tecidos[1].id], nome: "  Viva  Light Liso " });
    conferir(j.ok && j.juntados === 1 && j.rolos === 1, "juntou: um tecido entrou no outro, um rolo mudou de tecido");
    const depois = await db.fabric.findMany({ where: { companyId: loja.id }, include: { rolls: { orderBy: { color: "asc" } } } });
    conferir(depois.length === 1 && depois[0].id === tecidos[0].id && depois[0].name === "Viva Light Liso", "ficou UM tecido, com o nome dito (espaços arrumados)");
    conferir(
      depois[0].rolls.length === 2 &&
        depois[0].rolls.every((r) => {
          const a = antes.find((x) => x.id === r.id)!;
          return a.color === r.color && a.weightKg === r.weightKg && a.pricePerKg === r.pricePerKg && a.invoiceId === r.invoiceId;
        }),
      "os dois rolos estão nele, com a MESMA cor, peso, preço e nota"
    );
    conferir(depois[0].rolls.find((r) => r.id === vinho.id)!.remainingKg === vinho.remainingKg - 5, "o que já tinha sido cortado continua descontado");
    conferir((await db.cutRoll.count({ where: { cutId: corte.id, rollId: vinho.id } })) === 1, "o corte já feito segue apontando para o mesmo rolo");
    conferir((await db.fabricAlias.count({ where: { companyId: loja.id, fabricId: tecidos[0].id } })) === 2, "a memória do fornecedor veio junto (os dois códigos)");
    conferir((await db.commEvent.count({ where: { companyId: loja.id, type: "producao.tecidos-juntados" } })) === 1, "registro na Central de Comunicação");
    conferir((await db.fabric.count({ where: { companyId: vizinha.id } })) === 1 && (await db.fabricRoll.count({ where: { fabricId: daVizinha.id } })) === 1, "loja vizinha intocada");

    console.log("3b) o nome de outro tecido que já existe");
    const solto1 = await db.fabric.create({ data: { companyId: loja.id, name: "Suplex A", widthM: 1.5, yieldMPerKg: 3 } });
    const solto2 = await db.fabric.create({ data: { companyId: loja.id, name: "Suplex B", widthM: 1.5, yieldMPerKg: 3 } });
    const xara = await juntarTecidos(quem, { ficaId: solto1.id, outrosIds: [solto2.id], nome: "VIVA light  liso" });
    conferir(!xara.ok && xara.status === 409 && xara.frase.includes("Já existe outro tecido"), "juntar com o nome de um tecido de fora dos marcados: recusado com frase");
    conferir((await db.fabric.count({ where: { companyId: loja.id } })) === 3, "e os dois seguem separados");
    const mesmo = await juntarTecidos(quem, { ficaId: solto1.id, outrosIds: [solto2.id], nome: "Suplex B" });
    conferir(mesmo.ok && (await db.fabric.count({ where: { companyId: loja.id } })) === 2, "o nome de um dos MARCADOS pode ficar");
    await db.fabric.delete({ where: { id: solto1.id } });

    console.log("3c) rolo que tenta nascer no tecido durante o juntar");
    const alvo = await db.fabric.create({ data: { companyId: loja.id, name: "Alvo", widthM: 1.5, yieldMPerKg: 3 } });
    const some = await db.fabric.create({ data: { companyId: loja.id, name: "Vai sumir", widthM: 1.5, yieldMPerKg: 3 } });
    // o juntar e o lançamento de um rolo no tecido que vai sumir, ao mesmo tempo, várias vezes
    const corrida = await Promise.allSettled([
      juntarTecidos(quem, { ficaId: alvo.id, outrosIds: [some.id], nome: "Alvo" }),
      ...Array.from({ length: 6 }, (_, k) =>
        db.fabricRoll.create({ data: { fabricId: some.id, color: `Cor ${k}`, weightKg: 1, remainingKg: 1, pricePerKg: 10 } })
      ),
    ]);
    const nasceram = corrida.slice(1).filter((r) => r.status === "fulfilled").length;
    const juntou = corrida[0].status === "fulfilled" && corrida[0].value.ok;
    const vivos = await db.fabricRoll.count({ where: { fabricId: { in: [alvo.id, some.id] } } });
    conferir(vivos === nasceram, `nenhum rolo gravado sumiu (${nasceram} nasceram, ${vivos} existem; juntou: ${juntou})`);
    await db.fabric.deleteMany({ where: { id: { in: [alvo.id, some.id] } } });

    console.log("4) a nota seguinte cai no tecido juntado");
    const xml2 = nota("42270181303463000477550030005610001065546702", "561000");
    const p2 = await previaDaNota(loja.id, xml2);
    conferir(p2.ok && p2.previa.itens.every((i) => i.sugestao.origem === "lembrado" && i.sugestao.fabricId === tecidos[0].id), "as duas linhas vêm reconhecidas no tecido que ficou");
    conferir(p2.ok && p2.previa.itens[0].sugestao.color === "Vinho" && p2.previa.itens[1].sugestao.color === "Verde Militar", "cada uma com a cor da loja");
    const l2 = await lancarNota(quem, xml2, p2.ok ? p2.previa.itens.map((i) => ({ n: i.n, fabricId: i.sugestao.fabricId, color: i.sugestao.color })) : []);
    conferir(l2.ok && (await db.fabric.count({ where: { companyId: loja.id } })) === 1, "lançada: continua UM tecido");

    console.log("5) a lista do corte: tecido, depois cor");
    const rolos = await db.fabricRoll.findMany({
      where: { fabric: { companyId: loja.id, active: true }, remainingKg: { gt: 0 } },
      include: { fabric: true },
    });
    const lista = tecidosComSaldo(
      rolos.map((r) => ({
        id: r.id,
        fabricId: r.fabricId,
        fabricName: r.fabric.name,
        color: r.color,
        remainingKg: r.remainingKg,
        yieldMPerKg: r.fabric.yieldMPerKg,
        widthM: r.fabric.widthM,
        pricePerKg: r.pricePerKg,
        arrivedAt: r.arrivedAt.toISOString(),
        lotCode: r.lotCode,
      }))
    );
    conferir(lista.length === 1 && lista[0].cores.map((c) => c.color).join("|") === "Verde Militar|Vinho", "UM tecido na lista, com duas cores (quatro rolos por baixo)");
    const corVinho = lista[0].cores[1];
    const noBanco = await db.fabricRoll.aggregate({ where: { fabricId: tecidos[0].id, color: "Vinho" }, _sum: { remainingKg: true } });
    conferir(Math.abs(corVinho.remainingKg - (noBanco._sum.remainingKg ?? 0)) < 0.0005, "o que há de Vinho é a soma dos rolos no banco");
    conferir(corVinho.rolos[0].id === vinho.id, "o rolo mais antigo é o primeiro");
    const pede = vinho.remainingKg - 5 + 2; // esgota o rolo antigo e tira 2 kg do novo
    const rep = rolosDoCorte(lista, [{ fabricId: tecidos[0].id, color: "Vinho", kg: pede }]);
    conferir(rep.ok && rep.rolos.length === 2 && rep.rolos[0].rollId === vinho.id && rep.rolos[1].kg === 2, "o corte esgota o rolo antigo e tira o resto do novo");
    conferir(rep.ok && rep.rolos.every((x) => x.kg <= rolos.find((r) => r.id === x.rollId)!.remainingKg + 1e-9), "nenhuma parte passa do que o rolo tem (a porta do corte aceita)");
  } finally {
    await db.company.deleteMany({ where: { id: { in: [loja.id, vizinha.id] } } });
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
