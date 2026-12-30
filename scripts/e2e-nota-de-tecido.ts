/**
 * PROVA DE PONTA A PONTA — nota fiscal de tecido → estoque de tecidos
 * (RN-122), contra o Postgres local, pelo motor de verdade.
 *
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" npx tsx scripts/e2e-nota-de-tecido.ts
 *
 * Confere: a prévia sem gravar; o lançamento (dois itens do mesmo tecido novo
 * viram UM tecido com duas cores, quilos e valor do quilo da nota); a mesma
 * nota recusada na segunda vez; a memória reconhecendo na nota seguinte; a
 * linha que não é em kg; o desfazer (e a recusa com rolo já cortado); o código
 * novo reconhecido pelo nome; a loja vizinha intocada. Cria as próprias lojas e as apaga no fim.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/lib/db";
import { desfazerNota, lancarNota, previaDaNota } from "@/lib/producao/nota-de-tecido";

const conferir = (cond: boolean, t: string) => {
  console.log(`  ${cond ? "✅" : "❌"} ${t}`);
  if (!cond) process.exitCode = 1;
};
const xml = readFileSync(join(process.cwd(), "scripts/amostras/nota-de-tecido.xml"), "utf8");
/** a "nota seguinte" do mesmo fornecedor: outra chave, outro número, outros quilos */
const xml2 = xml
  .replaceAll("42261281303463000477550030005558411065546780", "42270181303463000477550030005560001065546781")
  .replace("<nNF>555841</nNF>", "<nNF>556000</nNF>")
  .replace("<qCom>47.9700</qCom>", "<qCom>20.0000</qCom>")
  .replace("<vProd>3027.39</vProd>", "<vProd>1300.00</vProd>");

async function main() {
  const marca = Date.now();
  const loja = await db.company.create({ data: { name: `Tecidos ${marca}`, slug: `tec-${marca}`, whatsapp: "5511999990000" } });
  const vizinha = await db.company.create({ data: { name: `Vizinha ${marca}`, slug: `tecviz-${marca}`, whatsapp: "5511999990001" } });
  const quem = { id: "u1", name: "Fulana", companyId: loja.id };
  try {
    const daVizinha = await db.fabric.create({
      data: { companyId: vizinha.id, name: "Viva Light Liso", widthM: 1.6, yieldMPerKg: 2.4 },
    });

    console.log("1) prévia — não grava nada");
    const p = await previaDaNota(loja.id, xml);
    conferir(p.ok && p.previa.itens.length === 2 && p.previa.jaLancada === null, "duas linhas, nota ainda não lançada");
    conferir(p.ok && p.previa.itens[1].precoPorKg === 63.1101, "valor do quilo do preto = 63,1101");
    conferir(p.ok && p.previa.itens[0].sugestao.fabricId === null, "tecido da loja vizinha NÃO é sugerido");
    conferir(p.ok && p.previa.itens[0].sugestao.color === "Branco", "cor reconhecida na descrição (Branco)");
    conferir((await db.fabricRoll.count({ where: { fabric: { companyId: loja.id } } })) === 0, "nenhum rolo gravado pela prévia");

    console.log("2) lançar — dois itens do mesmo tecido novo");
    const novo = { name: "Viva Light Liso", widthM: 1.6, yieldMPerKg: 2.4, grammage: 260, composition: "92% POLIAMIDA+8% ELASTANO" };
    const l = await lancarNota(quem, xml, [
      { n: 1, novo, color: "Branco", kg: 999 },
      { n: 2, novo: { ...novo, name: "VIVA  light liso" }, color: "Preto" },
    ]);
    conferir(l.ok, "lançou");
    const tecidos = await db.fabric.findMany({ where: { companyId: loja.id }, include: { rolls: { orderBy: { weightKg: "asc" } } } });
    conferir(tecidos.length === 1 && tecidos[0].rolls.length === 2, "UM tecido criado, com dois rolos (um por cor)");
    const [branco, preto] = tecidos[0].rolls;
    conferir(branco.weightKg === 15.38 && branco.remainingKg === 15.38, "branco: 15,38 kg — os quilos da NOTA, não os 999 mandados pela tela");
    conferir(preto.weightKg === 47.97 && preto.pricePerKg === 63.1101, "preto: 47,97 kg a 63,1101 por kg");
    conferir(preto.lotCode === "NF 555841" && Boolean(preto.invoiceId), "o rolo leva o número da nota");
    conferir(Math.abs(branco.weightKg * branco.pricePerKg + preto.weightKg * preto.pricePerKg - 3924.66) < 0.01, "quilos × valor do quilo fecha com o total da nota (3.924,66)");
    conferir((await db.fabric.count({ where: { companyId: vizinha.id } })) === 1 && (await db.fabricRoll.count({ where: { fabricId: daVizinha.id } })) === 0, "loja vizinha intocada");
    conferir((await db.commEvent.count({ where: { companyId: loja.id, type: "producao.nota-de-tecido" } })) === 1, "registro na Central de Comunicação");

    console.log("3) a mesma nota de novo");
    const de_novo = await lancarNota(quem, xml, [{ n: 1, fabricId: tecidos[0].id, color: "Branco" }]);
    conferir(!de_novo.ok && de_novo.status === 409, "recusada (409)");
    conferir((await db.fabricRoll.count({ where: { fabricId: tecidos[0].id } })) === 2, "nenhum rolo a mais");
    const p2 = await previaDaNota(loja.id, xml);
    conferir(p2.ok && p2.previa.jaLancada?.por === "Fulana", "a prévia diz que já foi lançada, e por quem");

    console.log("4) a nota seguinte do mesmo fornecedor — reconhece sozinho");
    const p3 = await previaDaNota(loja.id, xml2);
    conferir(p3.ok && p3.previa.itens.every((i) => i.sugestao.origem === "lembrado" && i.sugestao.fabricId === tecidos[0].id), "as duas linhas vêm com o tecido LEMBRADO");
    conferir(p3.ok && p3.previa.itens[1].sugestao.color === "Preto", "e a cor lembrada");
    const l2 = await lancarNota(quem, xml2, [{ n: 2, fabricId: tecidos[0].id, color: "Preto" }]);
    conferir(l2.ok && l2.rolos[0].kg === 20 && l2.rolos[0].precoPorKg === 65, "só a linha escolhida entra: 20 kg a 65,00");
    const soma = await db.fabricRoll.aggregate({ where: { fabricId: tecidos[0].id, color: "Preto" }, _sum: { remainingKg: true } });
    conferir(Math.abs((soma._sum.remainingKg ?? 0) - 67.97) < 0.001, "o preto SOMA no estoque: 47,97 + 20 = 67,97 kg");

    console.log("4b) avisos — remessa e nota gêmea");
    conferir(p.ok && p.previa.nota.remessa === true && p.previa.parecidaCom === null, "a nota de remessa é dita; sem gêmea na primeira vez");
    // a "nota de venda" do mesmo tecido: outra chave, mesmos quilos
    const venda = xml.replaceAll("42261281303463000477550030005558411065546780", "42261281303463000477550030005558401065546779").replace("<nNF>555841</nNF>", "<nNF>555840</nNF>");
    const pg = await previaDaNota(loja.id, venda);
    conferir(pg.ok && pg.previa.jaLancada === null && pg.previa.parecidaCom?.numero === "555841", "outra chave com os MESMOS quilos: avisa qual nota já entrou");

    console.log("4c) tecido desativado");
    await db.fabric.update({ where: { id: tecidos[0].id }, data: { active: false } });
    const pd = await previaDaNota(loja.id, venda);
    conferir(pd.ok && pd.previa.itens.every((i) => i.sugestao.fabricId === null) && pd.previa.tecidos.length === 0, "a memória de tecido desativado não é sugerida");
    const ld = await lancarNota(quem, venda, [{ n: 1, fabricId: tecidos[0].id, color: "Branco" }]);
    conferir(!ld.ok && ld.frase.includes("desativado"), "lançar em tecido desativado: recusado com frase");
    conferir((await db.fabricInvoice.count({ where: { companyId: loja.id, numero: "555840" } })) === 0, "e nada ficou gravado");
    await db.fabric.update({ where: { id: tecidos[0].id }, data: { active: true } });

    console.log("5) recusas — nada fica pela metade");
    const xml3 = xml2.replaceAll("5560001065546781", "5560011065546782").replace("<uCom>KG</uCom>", "<uCom>MT</uCom>");
    const semKg = await lancarNota(quem, xml3, [{ n: 1, fabricId: tecidos[0].id, color: "Branco" }, { n: 2, fabricId: tecidos[0].id, color: "Preto" }]);
    conferir(!semKg.ok && semKg.frase.includes("informe quantos quilos"), "linha em metro sem os quilos: recusa com frase");
    conferir((await db.fabricInvoice.count({ where: { companyId: loja.id } })) === 2, "e a nota não ficou gravada");
    const deFora = await lancarNota(quem, xml3, [{ n: 1, fabricId: daVizinha.id, color: "Branco", kg: 10 }]);
    conferir(!deFora.ok && (await db.fabricRoll.count({ where: { fabricId: daVizinha.id } })) === 0, "tecido de OUTRA loja: recusado, nada gravado");
    conferir((await db.fabricInvoice.count({ where: { companyId: loja.id } })) === 2, "a transação voltou inteira (nota não gravada)");
    const comKg = await lancarNota(quem, xml3, [{ n: 1, fabricId: tecidos[0].id, color: "Branco", kg: 10 }]);
    conferir(comKg.ok && comKg.rolos[0].kg === 10 && comKg.rolos[0].precoPorKg === 89.727, "linha em metro COM os quilos informados: 897,27 ÷ 10");

    console.log("6) desfazer");
    const outro = await desfazerNota({ ...quem, companyId: vizinha.id }, (l as { notaId: string }).notaId);
    conferir(!outro.ok, "a loja vizinha não desfaz a nota daqui");
    const d2 = await desfazerNota(quem, (l2 as { notaId: string }).notaId);
    conferir(d2.ok && d2.rolos === 1, "desfez a segunda nota (1 rolo)");
    conferir((await db.fabricRoll.count({ where: { fabricId: tecidos[0].id } })) === 3, "o rolo dela saiu; os outros ficaram");
    const pv = await previaDaNota(loja.id, xml2);
    conferir(pv.ok && pv.previa.jaLancada === null, "e ela pode ser lançada de novo");
    // um corte usa o preto da primeira nota: o desfazer é recusado
    const corte = await db.cutTicket.create({ data: { companyId: loja.id, code: 1, plannedKg: 5 } });
    await db.cutRoll.create({ data: { cutId: corte.id, rollId: preto.id, plannedKg: 5 } });
    await db.fabricRoll.update({ where: { id: preto.id }, data: { remainingKg: { decrement: 5 } } });
    const d1 = await desfazerNota(quem, (l as { notaId: string }).notaId);
    conferir(!d1.ok && d1.frase.includes("já foi usado em corte"), "nota com rolo já cortado: não desfaz, e diz qual");
    conferir((await db.fabricRoll.count({ where: { invoiceId: (l as { notaId: string }).notaId } })) === 2, "os rolos dela seguem lá");

    console.log("7) código NOVO do fornecedor — reconhece pelo nome (histórico)");
    const outraNota = (chave: string, numero: string, cod1: string, cod2: string) =>
      xml
        .replaceAll("42261281303463000477550030005558411065546780", chave)
        .replace("<nNF>555841</nNF>", `<nNF>${numero}</nNF>`)
        .replace("<cProd>80046883</cProd>", `<cProd>${cod1}</cProd>`)
        .replace("<cProd>80046884</cProd>", `<cProd>${cod2}</cProd>`)
        .replace("0001 BRANCO PAC", "0009 RUBY WINE PAC")
        .replace("<qCom>15.3800</qCom>", "<qCom>31.9300</qCom>");
    const xml4 = outraNota("42270181303463000477550030005570001065546784", "557000", "90000001", "90000002");
    const p4 = await previaDaNota(loja.id, xml4);
    conferir(
      p4.ok && p4.previa.itens[1].sugestao.origem === "pelo-nome" && p4.previa.itens[1].sugestao.fabricId === tecidos[0].id && p4.previa.itens[1].sugestao.color === "Preto",
      "PRETO com código novo e a mesma descrição: tecido e cor reconhecidos pelo nome"
    );
    conferir(
      p4.ok && p4.previa.itens[0].sugestao.origem === "pelo-nome" && p4.previa.itens[0].sugestao.fabricId === tecidos[0].id && p4.previa.itens[0].sugestao.color === "",
      "RUBY WINE nunca visto: reconhece o TECIDO, a cor fica para a pessoa dizer"
    );
    const l4 = await lancarNota(quem, xml4, [{ n: 1, fabricId: tecidos[0].id, color: "Vinho" }]);
    conferir(l4.ok && l4.rolos[0].kg === 31.93, "lançou o Ruby Wine como Vinho (31,93 kg)");
    const xml5 = outraNota("42270181303463000477550030005580001065546785", "558000", "90000077", "90000078");
    const p5 = await previaDaNota(loja.id, xml5);
    conferir(
      p5.ok && p5.previa.itens[0].sugestao.origem === "pelo-nome" && p5.previa.itens[0].sugestao.fabricId === tecidos[0].id && p5.previa.itens[0].sugestao.color === "Vinho",
      "na nota seguinte, com OUTRO código: RUBY WINE já vem como Vinho"
    );
    const pViz = await previaDaNota(vizinha.id, xml5);
    conferir(pViz.ok && pViz.previa.itens.every((i) => i.sugestao.origem !== "pelo-nome" && i.sugestao.origem !== "lembrado"), "a loja vizinha não herda o histórico daqui");

    console.log("8) desfazer leva junto o que a nota ensinou");
    const memoria = (codigo: string) => db.fabricAlias.count({ where: { companyId: loja.id, productCode: codigo } });
    // lançada errada: BLUE NIGHT como "Rosa"
    const xml6 = outraNota("42270181303463000477550030005590001065546786", "559000", "90000101", "90000102").replace("0009 RUBY WINE PAC", "0011 BLUE NIGHT PAC");
    const l6 = await lancarNota(quem, xml6, [{ n: 1, fabricId: tecidos[0].id, color: "Rosa" }]);
    conferir(l6.ok && (await memoria("90000101")) === 1, "o lançamento errado ensinou (BLUE NIGHT → Rosa)");
    const d6 = await desfazerNota(quem, (l6 as { notaId: string }).notaId);
    conferir(d6.ok && (await memoria("90000101")) === 0, "desfeita: a memória errada saiu junto");
    const p6 = await previaDaNota(loja.id, xml6.replace("<cProd>90000101</cProd>", "<cProd>90000199</cProd>"));
    conferir(p6.ok && p6.previa.itens[0].sugestao.color === "", "e BLUE NIGHT com outro código não vem mais como Rosa");
    // a memória que OUTRA nota confirma fica: Ruby Wine → Vinho veio da nota 557000
    const l5 = await lancarNota(quem, xml5, [{ n: 1, fabricId: tecidos[0].id, color: "Vinho" }]);
    conferir(l5.ok && (await memoria("90000077")) === 1, "segunda nota do Ruby Wine lançada (código 90000077)");
    const d5 = await desfazerNota(quem, (l5 as { notaId: string }).notaId);
    conferir(d5.ok && (await memoria("90000077")) === 1 && (await memoria("90000001")) === 1, "desfeita: Ruby Wine → Vinho FICA (a nota 557000 confirma)");
  } finally {
    await db.company.deleteMany({ where: { id: { in: [loja.id, vizinha.id] } } });
    await db.$disconnect();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
