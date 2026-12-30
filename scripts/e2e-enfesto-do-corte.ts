/**
 * PROVA DE PONTA A PONTA — o enfesto como ele é na mesa (RN-124), contra o
 * Postgres local e pelas ROTAS de verdade do corte.
 *
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" AUTH_SECRET=teste npx next dev -p 3999
 *   DATABASE_URL="postgresql://postgres@localhost:5433/vesticrm" APP_URL=http://127.0.0.1:3999 npx tsx scripts/e2e-enfesto-do-corte.ts
 *
 * Confere: a nota que diz quantos rolos vieram (os quilos divididos por
 * igual, a soma exata); dividir um rolo já lançado (e a recusa do que já
 * entrou em corte e do rolo de outra loja); o corte contado em ROLOS (um e
 * meio: o primeiro acaba, o segundo fica começado); as peças = folhas ×
 * vezes entrando na costura; e o rolo começado saindo primeiro no corte
 * seguinte. Cria as próprias lojas e as apaga no fim.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { lancarNota } from "@/lib/producao/nota-de-tecido";
import { dividirRolo } from "@/lib/producao/dividir-rolo";
import { kgComSobra, kgDosRolos, rolosDoCorte, tecidosComSaldo } from "@/lib/producao/tecido-do-corte";
import { gradeDoEnfesto } from "@/lib/producao/enfesto-do-corte";

const APP = process.env.APP_URL ?? "http://127.0.0.1:3999";
const conferir = (cond: boolean, t: string) => {
  console.log(`  ${cond ? "✅" : "❌"} ${t}`);
  if (!cond) process.exitCode = 1;
};
const xml = readFileSync(join(process.cwd(), "scripts/amostras/nota-de-tecido.xml"), "utf8");

async function login(email: string, password: string): Promise<string> {
  const r = await fetch(`${APP}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "manual",
  });
  if (!r.ok) throw new Error(`login ${email} falhou: ${r.status} ${await r.text()}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

async function estoqueDaLoja(companyId: string) {
  const rolos = await db.fabricRoll.findMany({
    where: { fabric: { companyId, active: true }, remainingKg: { gt: 0 } },
    include: { fabric: true },
  });
  return tecidosComSaldo(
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
      weightKg: r.weightKg,
    }))
  );
}

async function main() {
  const marca = Date.now();
  const senha = "senha-de-teste-123";
  const loja = await db.company.create({
    data: { name: `Enfesto ${marca}`, slug: `enf-${marca}`, whatsapp: "5511999990000", productionEnabled: true },
  });
  const vizinha = await db.company.create({ data: { name: `Vizinha ${marca}`, slug: `enfviz-${marca}`, whatsapp: "5511999990001" } });
  try {
    const admin = await db.user.create({
      data: { companyId: loja.id, name: "Dona", email: `dona-${marca}@teste.local`, passwordHash: await bcrypt.hash(senha, 4), role: "ADMIN" },
    });
    const quem = { id: admin.id, name: admin.name, companyId: loja.id };

    console.log("1) a nota diz quantos rolos vieram");
    const novo = { name: "Viva Light Liso", widthM: 1.6, yieldMPerKg: 2.4, grammage: 260, composition: "92% POLIAMIDA+8% ELASTANO" };
    const l = await lancarNota(quem, xml, [
      { n: 1, novo, color: "Branco", rolos: 1 },
      { n: 2, novo, color: "Preto", rolos: 3 },
    ]);
    conferir(l.ok, "lançou");
    const pretos = await db.fabricRoll.findMany({ where: { fabric: { companyId: loja.id }, color: "Preto" }, orderBy: { weightKg: "asc" } });
    const brancos = await db.fabricRoll.findMany({ where: { fabric: { companyId: loja.id }, color: "Branco" } });
    conferir(brancos.length === 1 && brancos[0].weightKg === 15.38, "branco: 1 rolo com os 15,38 kg da nota");
    conferir(pretos.length === 3 && pretos.map((r) => r.weightKg).join("|") === "15.99|15.99|15.99", "preto: 3 rolos de 15,99 kg");
    conferir(Math.round(pretos.reduce((a, r) => a + r.weightKg * 1000, 0)) === 47970, "a soma dos 3 fecha com os 47,97 kg da nota");
    conferir(pretos.every((r) => r.pricePerKg === 63.1101 && r.invoiceId === (l as { notaId: string }).notaId), "todos com o valor do quilo e a nota de origem");

    console.log("2) dividir um rolo já lançado");
    const tecido = await db.fabric.findFirstOrThrow({ where: { companyId: loja.id } });
    const antigo = await db.fabricRoll.create({ data: { fabricId: tecido.id, color: "Vermelho", lotCode: "NF 1", weightKg: 30.001, remainingKg: 30.001, pricePerKg: 50 } });
    const d = await dividirRolo(loja.id, antigo.id, 2);
    const vermelhos = await db.fabricRoll.findMany({ where: { fabricId: tecido.id, color: "Vermelho" }, orderBy: { weightKg: "asc" } });
    conferir(d.ok && vermelhos.length === 2 && vermelhos[0].weightKg === 15 && vermelhos[1].weightKg === 15.001, "30,001 kg viram 2 rolos: 15,000 e 15,001 (a soma fecha no grama)");
    conferir(vermelhos.every((r) => r.pricePerKg === 50 && r.lotCode === "NF 1" && r.remainingKg === r.weightKg), "mesmo lote e preço, saldo inteiro");
    conferir(!(await dividirRolo(vizinha.id, vermelhos[0].id, 2)).ok && (await db.fabricRoll.count({ where: { fabricId: tecido.id, color: "Vermelho" } })) === 2, "a loja vizinha não divide rolo daqui");
    conferir(!(await dividirRolo(loja.id, vermelhos[0].id, 1)).ok, "dividir em 1 não é dividir");

    console.log("3) o corte contado em ROLOS, pelas rotas");
    const cookie = await login(admin.email, senha);
    const api = async (metodo: string, caminho: string, corpo: unknown) => {
      const r = await fetch(`${APP}${caminho}`, { method: metodo, headers: { "content-type": "application/json", cookie }, body: JSON.stringify(corpo) });
      return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
    };
    const estoque = await estoqueDaLoja(loja.id);
    const cor = (nome: string) => estoque[0].cores.find((c) => c.color === nome)!;
    conferir(estoque.length === 1 && cor("Preto").rolos.length === 3 && cor("Vermelho").rolos.length === 2, "a lista do corte: preto 3 rolos, vermelho 2");
    const kgPreto = kgDosRolos(cor("Preto"), 1.5)!;
    const kgVermelho = kgDosRolos(cor("Vermelho"), 2)!;
    conferir(kgPreto === 23.985 && kgVermelho === 30.001, "1 rolo e meio de preto = 23,985 kg; 2 rolos de vermelho = 30,001 kg");
    conferir(kgDosRolos(cor("Preto"), 4) === null, "4 rolos de preto: não há");
    const rep = rolosDoCorte(estoque, [
      { fabricId: tecido.id, color: "Preto", kg: kgPreto },
      { fabricId: tecido.id, color: "Vermelho", kg: kgVermelho },
    ]);
    const grade = gradeDoEnfesto(
      [{ color: "Preto", folhas: 7 }, { color: "Vermelho", folhas: 5 }],
      [{ name: "Baby Look", size: "P", vezes: 2 }, { name: "Baby Look", size: "GG", vezes: 1 }, { name: "Alça", size: "M", vezes: 1 }]
    );
    conferir(grade.pecas === 48 && grade.itens.length === 6, "preto 7 + vermelho 5 folhas × (2+1+1) = 48 peças, em 6 linhas");
    const criado = await api("POST", "/api/producao/cortes", { rolos: rep.ok ? rep.rolos : [], sobras: [] });
    conferir(criado.status === 201 && criado.json.plannedKg === 53.986, "corte criado com 53,986 kg (os dois tecidos)");
    const prod = await api("PATCH", `/api/producao/cortes/${criado.json.id}`, {
      action: "producao",
      usedKg: criado.json.plannedKg,
      items: grade.itens.map((i) => ({ name: i.name, size: i.size, color: i.color, pieces: i.pieces })),
      destinoSobra: "CORTAR_DEPOIS",
    });
    conferir(prod.status === 200 && prod.json.status === "FECHADO" && prod.json.piecesTotal === 48, "as peças entraram e o corte FECHOU com 48 peças");
    const costura = await db.sewingItem.findMany({ where: { companyId: loja.id }, orderBy: [{ productName: "asc" }, { size: "asc" }, { color: "asc" }] });
    conferir(costura.length === 6 && costura.reduce((a, s) => a + s.cutPieces, 0) === 48, "a costura recebeu as 6 linhas, 48 peças");
    const bl = costura.find((s) => s.productName === "Baby Look" && s.size === "P" && s.color === "Preto");
    conferir(bl?.cutPieces === 14, "Baby Look P preta: 7 folhas × 2 vezes = 14");
    conferir(costura.find((s) => s.productName === "Alça" && s.color === "Vermelho")?.cutPieces === 5, "Alça M vermelha: 5 folhas × 1 = 5");

    console.log("4) o estoque de tecido depois do corte");
    const depois = await db.fabricRoll.findMany({ where: { fabricId: tecido.id }, orderBy: { remainingKg: "asc" } });
    const restoPreto = depois.filter((r) => r.color === "Preto").map((r) => r.remainingKg);
    conferir(restoPreto.join("|") === "0|7.995|15.99", "preto: um rolo acabou, um ficou pela metade (7,995 kg), um inteiro");
    conferir(depois.filter((r) => r.color === "Vermelho").every((r) => r.remainingKg === 0), "vermelho: os dois rolos acabaram");
    conferir(depois.filter((r) => r.color === "Branco")[0].remainingKg === 15.38, "branco: intocado");
    const agora = await estoqueDaLoja(loja.id);
    const pretoAgora = agora[0].cores.find((c) => c.color === "Preto")!;
    conferir(pretoAgora.rolos.length === 2 && pretoAgora.comecados === 1 && pretoAgora.rolos[0].remainingKg === 7.995, "na lista: 2 rolos de preto, 1 já começado — e ele sai PRIMEIRO");
    conferir(!agora[0].cores.some((c) => c.color === "Vermelho"), "vermelho saiu da lista (acabou)");
    conferir(kgDosRolos(pretoAgora, 1) === 7.995, "'1 rolo' de preto agora é o que resta do começado");
    conferir(!(await dividirRolo(loja.id, depois.find((r) => r.color === "Preto" && r.remainingKg === 7.995)!.id, 2)).ok, "rolo que já entrou em corte não se divide");

    console.log("5) dois cortes ao mesmo tempo no mesmo rolo");
    const inteiro = (await db.fabricRoll.findMany({ where: { fabricId: tecido.id, color: "Preto", remainingKg: 15.99 } }))[0];
    const juntos = await Promise.all([
      api("POST", "/api/producao/cortes", { rolos: [{ rollId: inteiro.id, kg: 15.99 }], sobras: [] }),
      api("POST", "/api/producao/cortes", { rolos: [{ rollId: inteiro.id, kg: 15.99 }], sobras: [] }),
    ]);
    const status = juntos.map((j) => j.status).sort().join("|");
    conferir(status === "201|409", `um corte entra e o outro é recusado (${status})`);
    conferir((await db.fabricRoll.findUniqueOrThrow({ where: { id: inteiro.id } })).remainingKg === 0, "o rolo ficou em zero, nunca negativo");
    // conforme o instante em que o segundo chega, quem recusa é a conferência
    // de saldo (o primeiro já gravou) ou a baixa condicionada (cruzaram no meio)
    const recusa = String(juntos.find((j) => j.status === 409)?.json.error);
    conferir(recusa.includes("mudou enquanto") || recusa.includes("tem só 0.00 kg"), "a recusa diz que o estoque mudou, ou que o rolo acabou");

    console.log("6) a nota com quilos de 4 casas");
    const xml4 = xml
      .replaceAll("42261281303463000477550030005558411065546780", "42270181303463000477550030005700001065546733")
      .replace("<nNF>555841</nNF>", "<nNF>570000</nNF>")
      .replace("<qCom>47.9700</qCom>", "<qCom>47.9701</qCom>");
    const l4 = await lancarNota(quem, xml4, [{ n: 2, fabricId: tecido.id, color: "Cinza", rolos: 1 }]);
    const cinza = await db.fabricRoll.findMany({ where: { fabricId: tecido.id, color: "Cinza" } });
    conferir(l4.ok && cinza.length === 1 && cinza[0].weightKg === 47.9701, "1 rolo: grava os 47,9701 kg EXATOS da nota");

    console.log("7) a sobra pesada volta para o estoque (RN-125)");
    const antesBranco = await estoqueDaLoja(loja.id);
    const branco = antesBranco[0].cores.find((c) => c.color === "Branco")!;
    const kgBranco = kgComSobra(kgDosRolos(branco, 1)!, 3.2)!;
    conferir(kgBranco === 12.18, "1 rolo de branco (15,38 kg) com 3,2 kg de sobra: o corte baixa 12,18 kg");
    const repB = rolosDoCorte(antesBranco, [{ fabricId: tecido.id, color: "Branco", kg: kgBranco }]);
    const corteB = await api("POST", "/api/producao/cortes", { rolos: repB.ok ? repB.rolos : [], sobras: [] });
    conferir(corteB.status === 201 && corteB.json.plannedKg === 12.18, "corte criado com 12,18 kg");
    const prodB = await api("PATCH", `/api/producao/cortes/${corteB.json.id}`, {
      action: "producao",
      usedKg: corteB.json.plannedKg,
      items: [{ name: "Alça", size: "M", color: "Branco", pieces: 6 }],
      destinoSobra: "CORTAR_DEPOIS",
    });
    conferir(prodB.status === 200 && prodB.json.status === "FECHADO", "as peças entraram e o corte fechou");
    const roloB = await db.fabricRoll.findMany({ where: { fabricId: tecido.id, color: "Branco" } });
    conferir(roloB.length === 1 && Math.round(roloB[0].remainingKg * 1000) === 3200 && roloB[0].weightKg === 15.38, "o rolo de branco ficou com os 3,2 kg pesados (nenhum rolo novo foi criado)");
    const depoisBranco = (await estoqueDaLoja(loja.id))[0].cores.find((c) => c.color === "Branco")!;
    conferir(depoisBranco.comecados === 1 && kgDosRolos(depoisBranco, 1) === 3.2, "na lista: branco com 1 rolo já começado, e '1 rolo' agora são os 3,2 kg");
    conferir(kgComSobra(kgDosRolos(depoisBranco, 1)!, 3.2) === null, "sobra igual ao que saiu não é sobra");
  } finally {
    await db.company.deleteMany({ where: { id: { in: [loja.id, vizinha.id] } } });
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
