/**
 * PROVA CONTRA O POSTGRES (RN-060): a separação por leitor ponta a ponta —
 * fila, abrir, bipe aceito/recusado/a mais, falta, concluir (status, carimbo,
 * histórico, aviso), visibilidade (RN-007) e uma separação ativa por pedido.
 *
 *   DATABASE_URL=... AUTH_SECRET=... NODE_PATH=./node_modules npx tsx --tsconfig tsconfig.json scripts/confere-separacao.ts
 */
import { db } from "@/lib/db";
import { aplicarRastreio } from "@/lib/rastreio";
import type { SessionUser } from "@/lib/auth";
import { estadoDaSeparacao as abrirSeparacao, concluirSeparacao as concluirDeVerdade, descartarSeparacaoAtiva, desfazerCarimboDeSeparacao, filaDeSeparacao, registrarBipe, registrarFalta, registrarNaMao, registrarProducao, registrarPronta, producaoParaATv } from "@/lib/etiquetas/separacao";
import { pacoteMudou } from "@/lib/etiquetas/separacao-regra";
import { dadosDeEnvioDoPedido } from "@/lib/etiquetas/imprimir";
import { sincronizarPedidoNoFinanceiro } from "@/lib/financeiro/porta-vendas";

// fora de um request do Next não existe `after()`: a porta do Financeiro é chamada direto
const concluirSeparacao = (u: SessionUser, o: string, c: { variantId: string; falta: number }[], carimbo?: string | null) =>
  concluirDeVerdade(u, o, c, carimbo, (id) => void sincronizarPedidoNoFinanceiro(id).catch(() => {}));

const check = (n: string, ok: boolean) => console.log(ok ? "✅" : "❌", n);
const tag = `sep-${Date.now()}`;

function sessao(u: { id: string; companyId: string; name: string; role: "ADMIN" | "SELLER" }): SessionUser {
  return { id: u.id, companyId: u.companyId, name: u.name, email: `${u.id}@x.x`, role: u.role, color: "#000", chatVisaoTotal: false, pedidosVisaoTotal: false, prefersDark: false, avatarUrl: null };
}

async function main() {
  const loja = await db.company.create({ data: { name: `L ${tag}`, slug: tag, etiquetasEnabled: true } });
  const cli = await db.customer.create({ data: { companyId: loja.id, name: "Maria", phone: "5511999990000" } });
  const vend = await db.user.create({ data: { companyId: loja.id, name: "Lara", email: `v-${tag}@x.x`, passwordHash: "x", role: "SELLER" } });
  const outra = await db.user.create({ data: { companyId: loja.id, name: "Juliana", email: `j-${tag}@x.x`, passwordHash: "x", role: "SELLER" } });
  const admin = await db.user.create({ data: { companyId: loja.id, name: "Dona", email: `a-${tag}@x.x`, passwordHash: "x", role: "ADMIN" } });
  const p = await db.product.create({
    data: {
      companyId: loja.id, name: "Vestido", sku: "V", category: "Vestidos", wholesalePrice: 50,
      variants: { create: [{ color: "Azul", size: "M", stock: 4 }, { color: "Azul", size: "G", stock: 10 }, { color: "Rosa", size: "M", stock: 6 }] },
    },
    include: { variants: true },
  });
  const [vM, vG, vR] = p.variants;
  const mk = (n: number, status: string, extra: Record<string, unknown> = {}) =>
    db.order.create({ data: { companyId: loja.id, customerId: cli.id, number: n, status: status as never, sellerId: vend.id, ...extra } });
  const item = (orderId: string, variantId: string, quantity: number) =>
    db.orderItem.create({ data: { orderId, productId: p.id, variantId, name: "Vestido", quantity, unitPrice: 50, total: 50 * quantity } });

  const pago = await mk(1, "PAGO", { paidAt: new Date(Date.now() - 3600_000) });
  await item(pago.id, vM.id, 2);
  await item(pago.id, vM.id, 1); // a MESMA variação em duas linhas: vira 3 numa só
  await item(pago.id, vG.id, 1);
  const orc = await mk(2, "ORCAMENTO");
  await item(orc.id, vM.id, 1);
  const enviado = await mk(3, "ENVIADO", { paidAt: new Date() });
  await item(enviado.id, vG.id, 1);
  const daOutra = await mk(4, "PAGO", { paidAt: new Date(), sellerId: outra.id });
  await item(daOutra.id, vR.id, 1);

  const sLara = sessao({ ...vend, role: "SELLER" });
  const sAdmin = sessao({ ...admin, role: "ADMIN" });

  // 1) a fila
  const fLara = await filaDeSeparacao(sLara);
  check("fila: só pedido PAGO ainda na loja (orçamento e enviado ficam fora)", fLara.aSeparar.length === 1 && fLara.aSeparar[0].id === pago.id);
  check("fila: vendedora não vê o pedido da colega (RN-007)", !fLara.aSeparar.some((l) => l.id === daOutra.id));
  const fAdmin = await filaDeSeparacao(sAdmin);
  check("fila: gerência vê os dois pedidos pagos, o mais antigo primeiro", fAdmin.aSeparar.length === 2 && fAdmin.aSeparar[0].id === pago.id);
  check("fila: soma as peças do pedido (2 + 1 + 1 = 4)", fAdmin.aSeparar[0].pecas === 4);

  // 2) abrir
  const recusaOrc = await abrirSeparacao(sLara, orc.id);
  check("abrir: orçamento é recusado com frase", "erro" in recusaOrc && /pago/.test(recusaOrc.erro));
  const recusaColega = await abrirSeparacao(sLara, daOutra.id);
  check("abrir: pedido da colega não abre (RN-007)", "erro" in recusaColega);
  const e1 = await abrirSeparacao(sLara, pago.id);
  if ("erro" in e1) throw new Error(e1.erro);
  check("abrir: a mesma variação em duas linhas vira UMA (pedida 3) e a outra linha vem junto", e1.itens.length === 2 && e1.itens.find((i) => i.variantId === vM.id)?.pedida === 3 && e1.itens.find((i) => i.variantId === vG.id)?.pedida === 1);
  check("abrir: cada linha traz o código de barras da variação", e1.itens.every((i) => i.codigo.length === 13));
  check("abrir: só olhar NÃO cria separação ativa (ninguém vira 'em separação por' à toa)", e1.quem === null && (await db.separacao.count({ where: { orderId: pago.id } })) === 0);
  check("fila: sem bipe, ninguém aparece separando", (await filaDeSeparacao(sAdmin)).aSeparar[0].emAndamento === null);

  // 3) bipes
  const bAntes = await registrarBipe(sLara, pago.id, vR.barcode!);
  check("bipe RECUSADO como primeiro não cria separação ativa (ninguém vira 'em separação por' por um bipe errado)", "aceito" in bAntes && !bAntes.aceito && (await db.separacao.count({ where: { orderId: pago.id } })) === 0);
  const b1 = await registrarBipe(sLara, pago.id, vM.barcode!);
  check("bipe: peça do pedido é aceita (1/3)", "aceito" in b1 && b1.aceito && b1.item.bipada === 1);
  const ativas = await db.separacao.count({ where: { orderId: pago.id, concluidaEm: null } });
  const e2 = await abrirSeparacao(sAdmin, pago.id);
  check("o primeiro bipe cria a separação ativa (UMA), e quem abre depois vê de quem é e o andamento", ativas === 1 && !("erro" in e2) && e2.quem?.nome === "Lara" && e2.itens.find((i) => i.variantId === vM.id)?.bipada === 1);
  const fAdmin2 = await filaDeSeparacao(sAdmin);
  check("fila: mostra quem está separando", fAdmin2.aSeparar[0].emAndamento?.quem === "Lara");
  const bErr = await registrarBipe(sLara, pago.id, vR.barcode!);
  check("bipe: peça que NÃO está no pedido é recusada", "aceito" in bErr && !bErr.aceito && bErr.motivo === "peca-errada");
  const bIleg = await registrarBipe(sLara, pago.id, "1234567890123");
  check("bipe: código ilegível é recusado", "aceito" in bIleg && !bIleg.aceito && bIleg.motivo === "codigo-ilegivel");
  const bG = await registrarBipe(sLara, pago.id, `${vG.barcode}\n`);
  check("bipe: com o Enter do leitor colado, aceita e fecha a linha (1/1)", "aceito" in bG && bG.aceito && bG.completa);
  const bMais = await registrarBipe(sLara, pago.id, vG.barcode!);
  check("bipe: peça A MAIS na linha completa é recusada", "aceito" in bMais && !bMais.aceito && bMais.motivo === "quantidade-a-mais");
  // dois bipes ao mesmo tempo da mesma linha: a trava entra um de cada vez
  const [c1, c2] = await Promise.all([registrarBipe(sLara, pago.id, vM.barcode!), registrarBipe(sLara, pago.id, vM.barcode!)]);
  const gravado = await db.separacao.findFirst({ where: { orderId: pago.id, concluidaEm: null } });
  const itensGravados = JSON.parse(gravado!.itens) as { variantId: string; bipada: number }[];
  check("bipe: dois bipes simultâneos entram um de cada vez (3/3 gravado, nenhum perdido)", "aceito" in c1 && c1.aceito && "aceito" in c2 && c2.aceito && itensGravados.find((i) => i.variantId === vM.id)?.bipada === 3);
  const bMais2 = await registrarBipe(sLara, pago.id, vM.barcode!);
  check("bipe: a 4ª da linha de 3 é recusada", "aceito" in bMais2 && !bMais2.aceito);
  const recusaColegaBipe = await registrarBipe(sLara, daOutra.id, vR.barcode!);
  check("bipe: no pedido da colega não registra (RN-007)", "erro" in recusaColegaBipe);

  // 4) concluir: com tudo bipado
  const semAbrir = await concluirSeparacao(sLara, daOutra.id, []);
  check("concluir: pedido fora do recorte não conclui", "erro" in semAbrir);
  const ok = await concluirSeparacao(sLara, pago.id, []);
  check("concluir: com toda linha fechada, conclui e devolve a contagem", "ok" in ok && ok.pecas === 4 && ok.faltas === 0);
  check("concluir: a resposta diz o PRÓXIMO da fila (modo bancada) — o pedido da colega, para a gerência… mas Lara só vê os dela: null", "ok" in ok && ok.proximo === null);
  const dep = await db.order.findUnique({ where: { id: pago.id }, include: { events: true } });
  check("concluir: pedido vira SEPARACAO com carimbo separadoEm", dep?.status === "SEPARACAO" && !!dep.separadoEm);
  check("concluir: o histórico do pedido diz QUEM separou", dep!.events.some((e) => e.type === "SEPARACAO" && e.description.includes("Separado com leitor por Lara") && e.userId === vend.id));
  check("concluir: a troca de status entra no histórico como toda troca", dep!.events.some((e) => e.type === "STATUS" && /Separação/.test(e.description)));
  check("concluir: a separação ativa fecha (concluidaEm)", (await db.separacao.count({ where: { orderId: pago.id, concluidaEm: null } })) === 0);
  check("concluir: sem falta, ninguém é avisado", (await db.notification.count({ where: { companyId: loja.id } })) === 0);
  const f3 = await filaDeSeparacao(sAdmin);
  check("fila: o pedido separado sai de 'a separar' e entra em 'separados'", !f3.aSeparar.some((l) => l.id === pago.id) && f3.separados.some((l) => l.id === pago.id));
  // ABA VELHA: carregou com carimbo null, outra tela concluiu → bipe, falta e concluir recusam e NÃO criam separação nova
  const velhaB = await registrarBipe(sLara, pago.id, vM.barcode!, null);
  const velhaF = await registrarFalta(sLara, pago.id, vM.id, 1, null);
  const velhaC = await concluirSeparacao(sLara, pago.id, [], null);
  check("aba velha (carimbo diferente): bipe, falta e concluir recusam com motivo 'concluida-fora'", [velhaB, velhaF, velhaC].every((r) => "erro" in r && r.motivo === "concluida-fora"));
  check("aba velha: nenhuma separação nova nasceu por cima da concluída", (await db.separacao.count({ where: { orderId: pago.id, concluidaEm: null } })) === 0);
  // a aba que carregou DEPOIS (carimbo igual ao do banco) pode separar de novo
  const carimboAtual = dep!.separadoEm!.toISOString();
  const deNovo = await registrarBipe(sLara, pago.id, vM.barcode!, carimboAtual);
  check("aba nova (carimbo igual): separar de novo é permitido", "aceito" in deNovo && deNovo.aceito);
  await db.separacao.deleteMany({ where: { orderId: pago.id, concluidaEm: null } });
  // separado de manhã e ENVIADO à tarde continua na conferência dos últimos 7 dias
  await db.order.update({ where: { id: pago.id }, data: { status: "ENVIADO" } });
  check("separados: pedido enviado depois de separado continua na lista de conferência", (await filaDeSeparacao(sAdmin)).separados.some((l) => l.id === pago.id));
  await db.order.update({ where: { id: pago.id }, data: { status: "SEPARACAO" } });

  // 5) falta, no pedido sem dona (aviso vai para a gerência) e em EM_PRODUCAO
  const semDona = await mk(5, "EM_PRODUCAO", { paidAt: new Date(), sellerId: null });
  await item(semDona.id, vR.id, 2);
  const e5 = await abrirSeparacao(sAdmin, semDona.id);
  if ("erro" in e5) throw new Error(e5.erro);
  check("abrir: em produção também entra", true);
  const naoPode = await concluirSeparacao(sAdmin, semDona.id, [{ variantId: vR.id, falta: 0 }]);
  check("concluir: sem bipar nada, recusa dizendo quantas faltam (a contagem do SERVIDOR é a que vale)", "erro" in naoPode && /faltam 2/.test(naoPode.erro));
  // a lojista edita o pedido NO MEIO: mais uma peça na linha e uma linha nova — o bipe seguinte já enxerga
  await db.orderItem.updateMany({ where: { orderId: semDona.id, variantId: vR.id }, data: { quantity: 3, total: 150 } });
  await item(semDona.id, vG.id, 1);
  const bNova = await registrarBipe(sAdmin, semDona.id, vG.barcode!);
  check("bipe: peça acrescentada ao pedido DEPOIS de abrir é aceita (o servidor lê o pedido de agora)", "aceito" in bNova && bNova.aceito);
  const b3 = await Promise.all([registrarBipe(sAdmin, semDona.id, vR.barcode!), registrarBipe(sAdmin, semDona.id, vR.barcode!), registrarBipe(sAdmin, semDona.id, vR.barcode!)]);
  check("bipe: a quantidade nova da linha (3) vale no servidor", b3.every((b) => "aceito" in b && b.aceito));
  // desfaz a edição e volta ao cenário da falta
  await db.orderItem.deleteMany({ where: { orderId: semDona.id, variantId: vG.id } });
  await db.orderItem.updateMany({ where: { orderId: semDona.id, variantId: vR.id }, data: { quantity: 2, total: 100 } });
  await db.separacao.updateMany({ where: { orderId: semDona.id }, data: { itens: JSON.stringify(e5.itens) } });
  await registrarBipe(sAdmin, semDona.id, vR.barcode!);
  const falta = await registrarFalta(sAdmin, semDona.id, vR.id, 5);
  check("falta: declarar registra (e cabe no que sobrou)", "ok" in falta && (JSON.parse((await db.separacao.findFirst({ where: { orderId: semDona.id, concluidaEm: null } }))!.itens) as { falta: number }[])[0].falta === 1);
  const comFalta = await concluirSeparacao(sAdmin, semDona.id, [{ variantId: vR.id, falta: 1 }]);
  check("concluir com falta: conclui e conta a falta", "ok" in comFalta && comFalta.faltas === 1 && comFalta.pecas === 1);
  const ev = await db.orderEvent.findFirst({ where: { orderId: semDona.id, type: "SEPARACAO" }, orderBy: { createdAt: "desc" } });
  check("concluir com falta: o histórico diz o que FALTOU", !!ev && /FALTOU: 1× Vestido Rosa · M/.test(ev.description));
  const avisos = await db.notification.findMany({ where: { companyId: loja.id } });
  check("concluir com falta, pedido sem dona: o aviso vai para a gerência (só ela)", avisos.length === 1 && avisos[0].userId === admin.id && avisos[0].orderId === semDona.id && /FALTA/.test(avisos[0].title));

  // 6) status não passa por cima de ENVIADO gravado no meio
  const corrida = await mk(6, "PAGO", { paidAt: new Date() });
  await item(corrida.id, vG.id, 1);
  await abrirSeparacao(sAdmin, corrida.id);
  await registrarBipe(sAdmin, corrida.id, vG.barcode!);
  await db.order.update({ where: { id: corrida.id }, data: { status: "ENVIADO" } });
  const r6 = await concluirSeparacao(sAdmin, corrida.id, []);
  const o6 = await db.order.findUnique({ where: { id: corrida.id } });
  check("concluir: pedido que virou ENVIADO no meio não conclui nem volta para SEPARACAO (saiu da fila)", "erro" in r6 && o6?.status === "ENVIADO" && !o6.separadoEm);

  // 7) pedido CANCELADO no meio: nem bipe nem conclusão
  const canc = await mk(7, "PAGO", { paidAt: new Date() });
  await item(canc.id, vG.id, 1);
  await abrirSeparacao(sAdmin, canc.id);
  await db.order.update({ where: { id: canc.id }, data: { status: "CANCELADO" } });
  const bCanc = await registrarBipe(sAdmin, canc.id, vG.barcode!);
  const cCanc = await concluirSeparacao(sAdmin, canc.id, []);
  check("bipe e concluir: pedido CANCELADO no meio recusam com frase (nada registrado)", "erro" in bCanc && "erro" in cCanc && (await db.orderEvent.count({ where: { orderId: canc.id, type: "SEPARACAO" } })) === 0);

  // 8) pedido sem peça com código conclui como conferido na mão
  const semCod = await mk(8, "PAGO", { paidAt: new Date() });
  await db.orderItem.create({ data: { orderId: semCod.id, name: "Item da loja online", quantity: 2, unitPrice: 10, total: 20 } });
  const e8 = await abrirSeparacao(sAdmin, semCod.id);
  check("abrir: pedido só com item sem código lista o item à parte", !("erro" in e8) && e8.itens.length === 0 && e8.semCodigo.length === 1);
  const r8 = await concluirSeparacao(sAdmin, semCod.id, []);
  const ev8 = await db.orderEvent.findFirst({ where: { orderId: semCod.id, type: "SEPARACAO" } });
  check("concluir: conclui como conferido na mão e o histórico diz", "ok" in r8 && !!ev8 && /conferida\(s\) na mão/.test(ev8.description));

  // 9) pedido editado depois de separado volta para a fila — mas só se o PACOTE mudou
  check("pacote: só preço não muda o pacote; quantidade ou peça nova mudam", !pacoteMudou([{ variantId: "a", quantity: 2 }], [{ variantId: "a", quantity: 2 }]) && pacoteMudou([{ variantId: "a", quantity: 2 }], [{ variantId: "a", quantity: 3 }]) && pacoteMudou([{ variantId: "a", quantity: 2 }], [{ variantId: "a", quantity: 1 }, { variantId: "b", quantity: 1 }]));
  await desfazerCarimboDeSeparacao(db, "outra-loja", semCod.id);
  check("carimbo: de outra loja não desfaz (RN-013)", !!(await db.order.findUnique({ where: { id: semCod.id } }))?.separadoEm);
  await desfazerCarimboDeSeparacao(db, loja.id, semCod.id);
  const o9 = await db.order.findUnique({ where: { id: semCod.id } });
  const f9 = await filaDeSeparacao(sAdmin);
  check("carimbo desfeito: o pedido volta para 'a separar'", !o9?.separadoEm && f9.aSeparar.some((l) => l.id === semCod.id));

  // 10b) etiqueta de ENVIO: CNPJ com razão social sai pela razão (RN-024)
  await db.customer.update({ where: { id: cli.id }, data: { cnpj: "12345678000195", legalName: "MARIA MODAS LTDA", city: "Fortaleza", state: "CE" } });
  const envio = await dadosDeEnvioDoPedido(loja.id, pago.id);
  check("etiqueta de envio: cliente com CNPJ e razão social sai pela razão social", envio.ok && envio.dados.cliente === "MARIA MODAS LTDA");
  await db.customer.update({ where: { id: cli.id }, data: { cnpj: null, legalName: null } });

  // 10) pedido pago SEM nenhuma peça não entra na fila (não há o que separar)
  const vazio = await mk(10, "PAGO", { paidAt: new Date() });
  const f10 = await filaDeSeparacao(sAdmin);
  const e10 = await abrirSeparacao(sAdmin, vazio.id);
  check("fila: pedido sem peça fica fora, e abrir recusa com frase", !f10.aSeparar.some((l) => l.id === vazio.id) && "erro" in e10 && !f10.cortada);

  // 11) pago → orçamento com separação em andamento → pago de novo: o rascunho é descartado, recomeça do zero, nunca duplica
  const vaiEVolta = await mk(11, "PAGO", { paidAt: new Date() });
  await item(vaiEVolta.id, vG.id, 2);
  await registrarBipe(sAdmin, vaiEVolta.id, vG.barcode!);
  check("vai-e-volta: um bipe gravado (1/2) com separação ativa", (await db.separacao.count({ where: { orderId: vaiEVolta.id, concluidaEm: null, descartadaEm: null } })) === 1);
  // a porta de edição do pedido faz isto ao sair da fila (aqui, direto na função)
  await db.order.update({ where: { id: vaiEVolta.id }, data: { status: "ORCAMENTO", paidAt: null } });
  await descartarSeparacaoAtiva(db, loja.id, vaiEVolta.id);
  check("vai-e-volta: saiu da fila → rascunho DESCARTADO (linha fica, carimbada)", (await db.separacao.count({ where: { orderId: vaiEVolta.id, descartadaEm: { not: null } } })) === 1 && !(await filaDeSeparacao(sAdmin)).aSeparar.some((l) => l.id === vaiEVolta.id));
  const bOrc = await registrarBipe(sAdmin, vaiEVolta.id, vG.barcode!);
  check("vai-e-volta: em orçamento o bipe é recusado", "erro" in bOrc);
  await db.order.update({ where: { id: vaiEVolta.id }, data: { status: "PAGO", paidAt: new Date() } });
  const f11 = await filaDeSeparacao(sAdmin);
  const e11 = await abrirSeparacao(sAdmin, vaiEVolta.id);
  check("vai-e-volta: pago de novo → UMA linha na fila, do zero (0/2), sem o rascunho velho", f11.aSeparar.filter((l) => l.id === vaiEVolta.id).length === 1 && !("erro" in e11) && e11.itens[0].bipada === 0 && e11.quem === null);
  const b11 = await registrarBipe(sAdmin, vaiEVolta.id, vG.barcode!);
  check("vai-e-volta: bipar de novo cria uma separação ativa NOVA (o índice parcial ignora a descartada)", "aceito" in b11 && b11.aceito && (await db.separacao.count({ where: { orderId: vaiEVolta.id } })) === 2 && (await db.separacao.count({ where: { orderId: vaiEVolta.id, concluidaEm: null, descartadaEm: null } })) === 1);
  const c11 = await concluirSeparacao(sAdmin, vaiEVolta.id, [{ variantId: vG.id, falta: 1 }]);
  check("vai-e-volta: conclui e a resposta traz o próximo da fila para a gerência", "ok" in c11 && c11.proximo !== null && c11.proximo.id !== vaiEVolta.id);

  // 12) modo bancada: o próximo NUNCA é o pedido que uma colega está separando
  const meu = await mk(12, "PAGO", { paidAt: new Date(Date.now() - 10 * 3600_000) });
  await item(meu.id, vG.id, 1);
  const daColega = await mk(13, "PAGO", { paidAt: new Date(Date.now() - 9 * 3600_000) });
  await item(daColega.id, vG.id, 1);
  const livre = await mk(14, "PAGO", { paidAt: new Date(Date.now() - 8 * 3600_000) });
  await item(livre.id, vG.id, 1);
  await registrarBipe(sLara, daColega.id, vG.barcode!); // Lara começou o #13
  await registrarBipe(sAdmin, meu.id, vG.barcode!);
  const c12 = await concluirSeparacao(sAdmin, meu.id, []);
  check("bancada: o próximo pula o pedido em andamento da colega e cai no livre mais antigo", "ok" in c12 && c12.proximo?.id === livre.id);

  // SEM LEITOR: conferir na mão com um clique na linha, e desmarcar
  const manual = await mk(20, "PAGO", { paidAt: new Date() });
  await item(manual.id, vM.id, 3);
  await item(manual.id, vG.id, 2);
  const semNada = await registrarNaMao(sLara, manual.id, vM.id, false);
  check("na mão: desmarcar linha que não tem marcação não cria separação ativa", "ok" in semNada && (await db.separacao.count({ where: { orderId: manual.id } })) === 0);
  await registrarBipe(sLara, manual.id, vM.barcode!);
  const m1 = await registrarNaMao(sLara, manual.id, vM.id, true);
  check("na mão: o clique fecha só o que FALTA da linha (1 bipada + 2 na mão de 3) — a quantidade é do servidor", "ok" in m1 && m1.item.bipada === 1 && m1.item.naMao === 2);
  const mMais = await registrarBipe(sLara, manual.id, vM.barcode!);
  check("na mão: linha marcada recusa bipe a mais", "aceito" in mMais && !mMais.aceito && mMais.motivo === "quantidade-a-mais");
  const cedo = await concluirSeparacao(sLara, manual.id, []);
  check("na mão: com a outra linha aberta, não conclui", "erro" in cedo);
  const d1 = await registrarNaMao(sLara, manual.id, vM.id, false);
  check("na mão: desmarcar tira só o que foi na mão — o bipe fica (1/3)", "ok" in d1 && d1.item.bipada === 1 && (d1.item.naMao ?? 0) === 0);
  const [p1, p2] = await Promise.all([registrarNaMao(sLara, manual.id, vM.id, true), registrarNaMao(sAdmin, manual.id, vM.id, true)]);
  const gM = JSON.parse((await db.separacao.findFirst({ where: { orderId: manual.id, concluidaEm: null } }))!.itens) as { variantId: string; bipada: number; naMao: number }[];
  check("na mão: dois cliques ao mesmo tempo não passam do pedido (1 + 2 = 3)", "ok" in p1 && "ok" in p2 && gM.find((i) => i.variantId === vM.id)?.naMao === 2);
  await registrarNaMao(sLara, manual.id, vG.id, true);
  check("na mão: peça que não está no pedido é recusada", "erro" in (await registrarNaMao(sLara, manual.id, vR.id, true)));
  check("na mão: no pedido da colega não registra (RN-007)", "erro" in (await registrarNaMao(sLara, daOutra.id, vR.id, true)));
  const okM = await concluirSeparacao(sLara, manual.id, []);
  check("na mão: conclui, e a resposta separa o bipado (1) do conferido na mão (4)", "ok" in okM && okM.pecas === 1 && okM.naMao === 4);
  const evM = await db.orderEvent.findMany({ where: { orderId: manual.id, type: "SEPARACAO" } });
  check("na mão: o histórico DIZ quantas foram bipadas e quantas conferidas na mão", evM.some((e) => e.description.includes("Separado por Lara: 1 peça bipada e 4 conferidas na mão (clique), de 5")));
  // SÓ PARTE DA LINHA: "preciso de 3 e só tenho 2" — o − e o + mandam o número
  const parte = await mk(23, "PAGO", { paidAt: new Date() });
  await item(parte.id, vM.id, 3);
  const q2 = await registrarNaMao(sLara, parte.id, vM.id, 2);
  check("parte: 2 de 3 conferidas na mão, a linha fica aberta", "ok" in q2 && q2.item.naMao === 2);
  check("parte: com 1 por resolver, não conclui", "erro" in (await concluirSeparacao(sLara, parte.id, [])));
  const q9 = await registrarNaMao(sLara, parte.id, vM.id, 99);
  check("parte: número além do pedido é cortado pelo servidor (3)", "ok" in q9 && q9.item.naMao === 3);
  await registrarNaMao(sLara, parte.id, vM.id, 2);
  const okP = await concluirSeparacao(sLara, parte.id, [{ variantId: vM.id, falta: 1 }]);
  check("parte: 2 na mão + 1 em falta conclui", "ok" in okP && okP.naMao === 2 && okP.faltas === 1);
  const evP = await db.orderEvent.findMany({ where: { orderId: parte.id, type: "SEPARACAO" } });
  check("parte: o histórico diz 2 de 3 na mão e a falta", evP.some((e) => e.description.includes("2 de 3") && e.description.includes("FALTOU")));
  const soMao = await mk(21, "PAGO", { paidAt: new Date() });
  await item(soMao.id, vG.id, 2);
  await registrarNaMao(sLara, soMao.id, vG.id, true);
  await concluirSeparacao(sLara, soMao.id, []);
  const evS = await db.orderEvent.findMany({ where: { orderId: soMao.id, type: "SEPARACAO" } });
  check("na mão: pedido todo no clique diz 'Separado SEM leitor por'", evS.some((e) => e.description.includes("Separado SEM leitor por Lara: 2 de 2 peças conferidas na mão")));
  const velhaM = await registrarNaMao(sLara, soMao.id, vG.id, true, null);
  check("na mão: aba velha (carimbo diferente) é recusada com 'concluida-fora'", "erro" in velhaM && velhaM.motivo === "concluida-fora");
  const cancM = await mk(22, "PAGO", { paidAt: new Date() });
  await item(cancM.id, vG.id, 1);
  await db.order.update({ where: { id: cancM.id }, data: { status: "CANCELADO" } });
  const rC = await registrarNaMao(sAdmin, cancM.id, vG.id, true);
  check("na mão: pedido CANCELADO não aceita marcação nem cria separação", "erro" in rC && (await db.separacao.count({ where: { orderId: cancM.id } })) === 0);

  // RN-116 — PASSAR PARA A PRODUÇÃO: "preciso de 8 e só tenho 4; as outras a confecção faz"
  const prod = await mk(30, "PAGO", { paidAt: new Date(Date.now() - 7200_000) });
  await item(prod.id, vM.id, 8);
  await item(prod.id, vG.id, 1);
  await registrarNaMao(sLara, prod.id, vM.id, 4);
  const pr1 = await registrarProducao(sLara, prod.id, vM.id, 99);
  check("producao: o servidor corta no que não foi conferido (4 de 8)", "ok" in pr1 && pr1.item.producao === 4 && !!pr1.item.producaoEm);
  const filaP1 = await filaDeSeparacao(sLara);
  const naFila1 = filaP1.aSeparar.find((x) => x.id === prod.id);
  check("producao: a fila mostra a peça, a quantidade e que AINDA há o que separar", naFila1?.producao?.total === 4 && naFila1.producao.pecas[0].rotulo === "Vestido" && naFila1.producao.pecas[0].detalhe === "Azul · M" && naFila1.producao.soFaltaEla === false);
  await registrarNaMao(sLara, prod.id, vG.id, true);
  const naFila2 = (await filaDeSeparacao(sLara)).aSeparar.find((x) => x.id === prod.id);
  check("producao: com o resto conferido, SÓ FALTA ELA", naFila2?.producao?.soFaltaEla === true);
  const naoConclui = await concluirSeparacao(sLara, prod.id, [{ variantId: vM.id, falta: 4 }]);
  check("producao: o pedido NÃO conclui enquanto espera (nem com a falta mandada pela tela)", "erro" in naoConclui && /produção/.test(naoConclui.erro));
  check("producao: e segue sem carimbo, no status de antes", (await db.order.findUnique({ where: { id: prod.id } }))?.separadoEm === null);
  const evPr = await db.orderEvent.findMany({ where: { orderId: prod.id, type: "SEPARACAO" } });
  check("producao: o histórico diz quem passou, quantas e qual peça", evPr.some((e) => e.description.includes("Lara passou para a PRODUÇÃO: 4× Vestido Azul · M")));
  // o próximo da bancada não é o pedido que só espera a produção
  const antesDele = await mk(31, "PAGO", { paidAt: new Date(Date.now() - 3600_000) });
  await item(antesDele.id, vG.id, 1);
  const outroP = await mk(32, "PAGO", { paidAt: new Date(Date.now() - 1800_000) });
  await item(outroP.id, vG.id, 1);
  await registrarNaMao(sLara, antesDele.id, vG.id, true);
  const okAntes = await concluirSeparacao(sLara, antesDele.id, []);
  check("producao: 'o próximo' pula o pedido que só espera a produção", "ok" in okAntes && okAntes.proximo?.id !== prod.id && okAntes.proximo !== null);
  // a peça chegou: 1 pelo leitor, 2 na mão — saem da produção sozinhas
  const codM = (await db.productVariant.findUnique({ where: { id: vM.id } }))!.barcode!;
  await registrarBipe(sLara, prod.id, codM);
  await registrarNaMao(sLara, prod.id, vM.id, 6);
  const meio = await abrirSeparacao(sLara, prod.id);
  const linhaM = "itens" in meio ? meio.itens.find((i) => i.variantId === vM.id) : null;
  check("producao: conferir a peça que chegou tira da produção sozinha (resta 1)", linhaM?.bipada === 1 && linhaM.naMao === 6 && linhaM.producao === 1);
  // a última não vem: muda para "sai sem ela" — a falta toma o lugar da produção
  await registrarFalta(sLara, prod.id, vM.id, 1);
  const okPr = await concluirSeparacao(sLara, prod.id, [{ variantId: vM.id, falta: 1 }]);
  check("producao: com a última em falta, conclui (1 bipada, 7 na mão, 1 falta)", "ok" in okPr && okPr.pecas === 1 && okPr.naMao === 7 && okPr.faltas === 1);
  const depois = (await filaDeSeparacao(sLara)).separados.find((x) => x.id === prod.id);
  check("producao: concluído, não há mais nada na produção", !!depois && depois.producao === null);
  const evSaida = await db.orderEvent.findMany({ where: { orderId: prod.id, type: "SEPARACAO" } });
  check("producao: o histórico diz que a última saiu da produção porque o pacote vai sem ela", evSaida.some((e) => e.description.includes("Saiu da produção: 1× Vestido Azul · M") && e.description.includes("sair sem ela")));
  // pedido JÁ SEPARADO e aberto de novo: a peça passada ali aparece na fila
  const pr3 = await registrarProducao(sLara, prod.id, vM.id, 2, "ok" in okPr ? (await db.order.findUnique({ where: { id: prod.id } }))!.separadoEm!.toISOString() : null);
  const reaberto = (await filaDeSeparacao(sLara)).separados.find((x) => x.id === prod.id);
  check("producao: em pedido já separado e aberto de novo, a peça passada aparece", "ok" in pr3 && reaberto?.producao?.total === 2);
  const chegou = await registrarNaMao(sLara, prod.id, vM.id, true, reaberto!.separadoEm!.toISOString());
  check("producao: o toque fecha só o que está sem destino (6), as 2 seguem na produção", "ok" in chegou && chegou.item.naMao === 6 && chegou.item.producao === 2);
  await registrarNaMao(sLara, prod.id, vM.id, true, reaberto!.separadoEm!.toISOString());
  const evCheg = await db.orderEvent.findMany({ where: { orderId: prod.id, type: "SEPARACAO" } });
  check("producao: quando chega e é conferida na mão, o histórico diz", evCheg.some((e) => e.description.includes("Saiu da produção: 2× Vestido Azul · M") && e.description.includes("conferida na mão")));
  // tirar da produção à mão, e pedido cancelado
  const prod2 = await mk(33, "PAGO", { paidAt: new Date() });
  await item(prod2.id, vR.id, 2);
  await registrarProducao(sLara, prod2.id, vR.id, 2);
  const tirou = await registrarProducao(sLara, prod2.id, vR.id, 0);
  const evT = await db.orderEvent.findMany({ where: { orderId: prod2.id, type: "SEPARACAO" } });
  check("producao: zero tira, e o histórico diz", "ok" in tirou && !tirou.item.producao && evT.some((e) => e.description.includes("tirou da produção")));
  await registrarProducao(sLara, prod2.id, vR.id, 2);
  check("producao: pedido de colega (RN-007) é recusado", "erro" in (await registrarProducao(sessao({ ...outra, role: "SELLER" }), prod2.id, vR.id, 1)));

  // RN-117 — PEÇA PRONTA: a expedição avisa que voltou da produção; o pedido volta para "A separar"
  const naTv0 = await producaoParaATv(sAdmin);
  check("pronta: a TV lê o pedido com peça na produção", naTv0.pedidos.some((x) => x.id === prod2.id && x.producao?.total === 2));
  const antesDaPronta = (await filaDeSeparacao(sAdmin)).aSeparar.find((x) => x.id === prod2.id);
  check("pronta: antes, o pedido só espera a produção", antesDaPronta?.producao?.soFaltaEla === true);
  const quemSeparava = (await db.separacao.findFirst({ where: { orderId: prod2.id, concluidaEm: null, descartadaEm: null } }))?.userId;
  const pronta1 = await registrarPronta(sAdmin, prod2.id, vR.id, true);
  check("pronta: marca tudo que a linha tem na produção, com a data", "ok" in pronta1 && pronta1.item.pronta === 2 && !!pronta1.item.prontaEm && pronta1.item.producao === 2);
  const depoisDaPronta = (await filaDeSeparacao(sAdmin)).aSeparar.find((x) => x.id === prod2.id);
  check("pronta: o pedido deixa de ser 'só esperar' e a fila diz quantas voltaram", depoisDaPronta?.producao?.prontas === 2 && depoisDaPronta.producao.soFaltaEla === false);
  check("pronta: quem avisa NÃO assume a separação", (await db.separacao.findFirst({ where: { orderId: prod2.id, concluidaEm: null, descartadaEm: null } }))?.userId === quemSeparava);
  const evPronta = await db.orderEvent.findMany({ where: { orderId: prod2.id, type: "SEPARACAO" } });
  check("pronta: o histórico diz quem marcou", evPronta.some((e) => e.description.includes("marcou como PRONTA: 2× ")));
  check("pronta: marcar de novo não repete o histórico", "ok" in (await registrarPronta(sAdmin, prod2.id, vR.id, true)) && (await db.orderEvent.count({ where: { orderId: prod2.id, description: { contains: "marcou como PRONTA" } } })) === 1);
  check("pronta: NÃO conclui só por estar pronta", "erro" in (await concluirSeparacao(sLara, prod2.id, [])));
  check("pronta: pedido de colega (RN-007) é recusado", "erro" in (await registrarPronta(sessao({ ...outra, role: "SELLER" }), prod2.id, vR.id, true)));
  const desfez = await registrarPronta(sAdmin, prod2.id, vR.id, false);
  check("pronta: desfazer volta a esperar, e o histórico diz", "ok" in desfez && !desfez.item.pronta && (await db.orderEvent.count({ where: { orderId: prod2.id, description: { contains: 'desfez o "pronta"' } } })) === 1);
  await registrarPronta(sAdmin, prod2.id, vR.id, true);
  const cod = (await abrirSeparacao(sLara, prod2.id)) as { itens: { variantId: string; codigo: string }[] };
  const bipeDaPronta = await registrarBipe(sLara, prod2.id, cod.itens.find((i) => i.variantId === vR.id)!.codigo);
  check("pronta: o bipe da que chegou tira da produção E da pronta (resta 1 e 1)", "aceito" in bipeDaPronta && bipeDaPronta.aceito && bipeDaPronta.item.producao === 1 && bipeDaPronta.item.pronta === 1);
  const semProducao = await mk(34, "PAGO", { paidAt: new Date() });
  await item(semProducao.id, vR.id, 1);
  check("pronta: peça que não está na produção é recusada", "erro" in (await registrarPronta(sAdmin, semProducao.id, vR.id, true)));
  await db.$transaction(async (tx) => {
    await tx.order.update({ where: { id: prod2.id }, data: { status: "CANCELADO" } });
    await descartarSeparacaoAtiva(tx, loja.id, prod2.id);
  });
  const rCanc = await registrarProducao(sAdmin, prod2.id, vR.id, 1);
  check("producao: pedido CANCELADO não aceita, e some da lista de produção", "erro" in rCanc);
  await db.order.update({ where: { id: prod2.id }, data: { status: "PAGO" } });
  const voltou = (await filaDeSeparacao(sAdmin)).aSeparar.find((x) => x.id === prod2.id);
  check("producao: restaurado, o rascunho descartado não traz a produção de volta", !!voltou && voltou.producao === null);

  // AUDITORIA (11/12/2026) — a transportadora posta o pacote com a separação ainda em andamento:
  // o rastreio muda o pedido para ENVIADO sozinho e o rascunho tem que ser descartado, como nas outras portas
  const postado = await mk(35, "PAGO", { paidAt: new Date() });
  await item(postado.id, vR.id, 2);
  await registrarProducao(sLara, postado.id, vR.id, 2);
  const envioDoPostado = await db.shipping.create({ data: { orderId: postado.id, meOrderId: `me-${tag}`, meStatus: "ETIQUETA" } });
  await aplicarRastreio({
    companyId: loja.id,
    envio: { id: envioDoPostado.id, orderId: postado.id, meStatus: "ETIQUETA", trackingCode: null, shippedAt: null, deliveredAt: null, publicCode: null, prazoDias: null, previstoAte: null },
    tracking: { tracking: "BR999", status: "posted", postedAt: new Date() },
  });
  check("rastreio: o pedido postado pela transportadora vira ENVIADO", (await db.order.findUnique({ where: { id: postado.id } }))?.status === "ENVIADO");
  check("rastreio: e a separação em andamento dele é DESCARTADA (não fica pendurada)", (await db.separacao.count({ where: { orderId: postado.id, concluidaEm: null, descartadaEm: null } })) === 0);
  check("rastreio: a peça dele sai da TV da produção", !(await producaoParaATv(sAdmin)).pedidos.some((x) => x.id === postado.id));

  await db.company.delete({ where: { id: loja.id } });
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
