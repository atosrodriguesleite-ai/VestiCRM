/**
 * OS NÚMEROS DA SEPARAÇÃO BATEM ENTRE SI? (auditoria pedida pelo dono, 11/12/2026)
 *
 * Roda a conta de CADA tela lado a lado sobre os mesmos dados, para toda loja
 * do banco com o módulo ligado: fila × folha da expedição × tela do bipe ×
 * quadro "O que produzir" × folha de produção × TV × histórico × banco cru.
 * Só LÊ.
 *
 *   DATABASE_URL=... AUTH_SECRET=... NODE_PATH=./node_modules npx tsx --tsconfig tsconfig.json scripts/confere-numeros-separacao.ts
 */
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import { estadoDaSeparacao, filaDeSeparacao, pedidosNaLoja, producaoParaATv, STATUS_NA_FILA } from "@/lib/etiquetas/separacao";
import { producaoDoPedido, resolvidas, resumoDaSeparacao, semDestino, lerItensDaSeparacao } from "@/lib/etiquetas/separacao-regra";
import { contarVisoes, pertenceAVisao, somarParaProducao, VISOES } from "@/lib/etiquetas/expedicao-regra";
import { montarProducaoDaTv } from "@/lib/etiquetas/producao-tv-regra";

let ok = 0;
let ruim = 0;
function check(nome: string, cond: boolean, detalhe = "") {
  if (cond) ok++;
  else {
    ruim++;
    console.log(`❌ ${nome}${detalhe ? ` — ${detalhe}` : ""}`);
  }
}

async function main() {
  const lojas = await db.company.findMany({ where: { etiquetasEnabled: true }, select: { id: true, name: true } });
  for (const loja of lojas) {
    const admin = await db.user.findFirst({ where: { companyId: loja.id, role: "ADMIN", active: true } });
    if (!admin) continue;
    const u = { id: admin.id, companyId: loja.id, name: admin.name, email: admin.email, role: "ADMIN", color: "#000", chatVisaoTotal: false, pedidosVisaoTotal: false } as SessionUser;
    const agora = new Date();
    const [fila, folha, tv] = await Promise.all([filaDeSeparacao(u), pedidosNaLoja(u), producaoParaATv(u)]);
    const vistos = new Set(fila.separados.map((l) => l.id));
    const todas = [...fila.aSeparar.filter((l) => !vistos.has(l.id)), ...fila.separados];
    const naLoja = todas.filter((l) => l.naLoja);
    console.log(`\n== ${loja.name}: ${naLoja.length} pedidos na loja, ${todas.length - naLoja.length} separados que já saíram`);

    // 1. fila × folha da expedição × banco cru
    const cru = await db.order.count({ where: { companyId: loja.id, status: { in: [...STATUS_NA_FILA] }, items: { some: {} } } });
    check("fila e folha da expedição mostram os MESMOS pedidos na loja", naLoja.length === folha.pedidos.length && naLoja.every((l) => folha.pedidos.some((f) => f.id === l.id)), `${naLoja.length} × ${folha.pedidos.length}`);
    check("e batem com a contagem direta no banco", fila.cortada || folha.cortada || naLoja.length === cru, `${naLoja.length} × ${cru}`);
    check("nenhum pedido aparece duas vezes", new Set(todas.map((l) => l.id)).size === todas.length);

    // 2. os cartões: cada pedido na loja está em "separar", em "aguardando" ou só esperando a produção
    const conta = contarVisoes(todas, agora);
    for (const v of VISOES) check(`cartão ${v} = tamanho da lista dele`, conta[v] === todas.filter((l) => pertenceAVisao(l, v, agora)).length);
    const soEsperando = naLoja.filter((l) => !l.separadoEm && l.producao?.soFaltaEla).length;
    check("A separar + Aguardando envio + só esperando produção = na loja", conta.separar + conta.aguardando + soEsperando === naLoja.length, `${conta.separar}+${conta.aguardando}+${soEsperando} × ${naLoja.length}`);
    check("Enviados = separados que saíram de verdade", conta.enviados === todas.filter((l) => l.saiu).length);

    // 3. pedido a pedido: a linha da fila × a tela do bipe × o pedido no banco
    let pecasNaProducao = 0;
    let prontas = 0;
    for (const l of naLoja) {
      const [estado, itensCru, ativa] = await Promise.all([
        estadoDaSeparacao(u, l.id),
        db.orderItem.aggregate({ where: { orderId: l.id }, _sum: { quantity: true } }),
        db.separacao.findMany({ where: { orderId: l.id, concluidaEm: null, descartadaEm: null }, select: { itens: true } }),
      ]);
      check(`${l.numero}: peças da linha = soma dos itens do pedido`, l.pecas === (itensCru._sum.quantity ?? 0), `${l.pecas} × ${itensCru._sum.quantity}`);
      check(`${l.numero}: no máximo UMA separação em andamento`, ativa.length <= 1, String(ativa.length));
      check(`${l.numero}: "em separação por" só com separação em andamento`, Boolean(l.emAndamento) === (ativa.length === 1));
      if ("erro" in estado) {
        check(`${l.numero}: a tela do bipe abre`, false, estado.erro);
        continue;
      }
      const r = resumoDaSeparacao(estado.itens);
      const semCodigo = estado.semCodigo.reduce((s, x) => s + x.quantidade, 0);
      check(`${l.numero}: peças com código + sem código = peças do pedido`, r.pedidas + semCodigo === l.pecas, `${r.pedidas}+${semCodigo} × ${l.pecas}`);
      const livres = estado.itens.reduce((s, i) => s + semDestino(i), 0);
      check(`${l.numero}: bipadas + na mão + falta + produção + sem destino = pedidas`, r.bipadas + r.naMao + r.faltas + r.producao + livres === r.pedidas, JSON.stringify({ ...r, livres }));
      check(`${l.numero}: nenhuma linha passa do pedido, e a pronta cabe na produção`, estado.itens.every((i) => resolvidas(i) + (i.producao ?? 0) <= i.pedida && (i.pronta ?? 0) <= (i.producao ?? 0)));
      // a produção da FILA é a mesma da tela do bipe
      const daTela = producaoDoPedido(estado.itens);
      check(
        `${l.numero}: produção na fila = produção na tela do bipe`,
        (l.producao?.total ?? 0) === (daTela?.total ?? 0) && (l.producao?.prontas ?? 0) === (daTela?.prontas ?? 0) && (l.producao?.soFaltaEla ?? false) === (daTela?.soFaltaEla ?? false),
        `${JSON.stringify(l.producao && { t: l.producao.total, p: l.producao.prontas, s: l.producao.soFaltaEla })} × ${JSON.stringify(daTela && { t: daTela.total, p: daTela.prontas, s: daTela.soFaltaEla })}`
      );
      check(`${l.numero}: produção na fila = produção no resumo do bipe`, (l.producao?.total ?? 0) === r.producao && (l.producao?.prontas ?? 0) === r.prontas);
      // o gravado cru nunca tem mais na produção do que a tela diz (a tela corta pelo pedido de hoje)
      const gravado = lerItensDaSeparacao(ativa[0]?.itens).reduce((s, i) => s + (i.producao ?? 0), 0);
      check(`${l.numero}: a tela nunca mostra MAIS produção do que está gravado`, r.producao <= gravado, `${r.producao} × ${gravado}`);
      pecasNaProducao += l.producao?.total ?? 0;
      prontas += l.producao?.prontas ?? 0;
    }

    // 4. produção: quadro × folha × TV
    const comProducao = naLoja.filter((l) => pertenceAVisao(l, "producao", agora));
    const quadro = somarParaProducao(comProducao);
    const aFazer = quadro.reduce((s, p) => s + p.quantidade, 0);
    const prontasDoQuadro = quadro.reduce((s, p) => s + p.prontas, 0);
    check("quadro: a fazer + prontas = tudo que os pedidos têm na produção", aFazer + prontasDoQuadro === pecasNaProducao, `${aFazer}+${prontasDoQuadro} × ${pecasNaProducao}`);
    check("quadro: prontas = soma das prontas dos pedidos", prontasDoQuadro === prontas);
    check("quadro: cada peça = soma dos pedidos dela", quadro.every((p) => p.quantidade + p.prontas === p.pedidos.reduce((s, o) => s + o.quantidade, 0) && p.prontas === p.pedidos.reduce((s, o) => s + o.pronta, 0)));
    const folhaProd = somarParaProducao(folha.pedidos.filter((p) => p.producao)).filter((p) => p.quantidade > 0);
    check("folha de produção: total a fazer = quadro", folhaProd.reduce((s, p) => s + p.quantidade, 0) === aFazer);
    const daTv = montarProducaoDaTv(tv.pedidos, agora);
    check("TV: peças para fazer = quadro", daTv.placar.pecas === aFazer, `${daTv.placar.pecas} × ${aFazer}`);
    check("TV: prontas = quadro", daTv.placar.prontas === prontasDoQuadro, `${daTv.placar.prontas} × ${prontasDoQuadro}`);
    check("TV: pedidos esperando = pedidos com peça ainda por fazer", daTv.placar.pedidos === comProducao.filter((l) => l.producao!.total > l.producao!.prontas).length);
    check("TV: os mesmos pedidos do cartão Para produção", tv.pedidos.length === comProducao.length && tv.pedidos.every((t) => comProducao.some((l) => l.id === t.id)), `${tv.pedidos.length} × ${comProducao.length}`);
    check("TV: cada cartão = a mesma quantidade do quadro", daTv.pecas.every((c) => quadro.find((q) => q.chave === c.chave)?.quantidade === c.quantidade) && daTv.pecas.length === quadro.filter((q) => q.quantidade > 0).length);
    check("TV: com pressa nunca passa do total", daTv.placar.urgentes <= daTv.placar.pecas);
    console.log(`   produção: ${aFazer} a fazer · ${prontasDoQuadro} prontas · ${comProducao.length} pedidos | cartões: ${JSON.stringify(conta)}`);

    // 5. o que ficou gravado: separação concluída × carimbo × histórico
    const concluidas = await db.separacao.findMany({
      where: { companyId: loja.id, concluidaEm: { not: null } },
      select: { orderId: true, itens: true, faltas: true, concluidaEm: true, order: { select: { number: true, separadoEm: true, status: true } } },
      orderBy: { concluidaEm: "desc" },
      take: 300,
    });
    const ultimaPorPedido = new Map<string, (typeof concluidas)[number]>();
    for (const c of concluidas) if (!ultimaPorPedido.has(c.orderId)) ultimaPorPedido.set(c.orderId, c);
    for (const c of concluidas) {
      const itens = lerItensDaSeparacao(c.itens);
      const r = resumoDaSeparacao(itens);
      check(`#${c.order.number}: separação concluída fechou toda linha e não deixou nada na produção`, r.faltamBipar === 0 && r.producao === 0, JSON.stringify(r));
      check(`#${c.order.number}: faltas gravadas = soma das faltas das linhas`, c.faltas === r.faltas, `${c.faltas} × ${r.faltas}`);
    }
    for (const c of ultimaPorPedido.values()) {
      // carimbo presente ⇒ é o da última conclusão; carimbo ausente é legítimo (pedido mudou ou voltou a ser pago)
      if (c.order.separadoEm) check(`#${c.order.number}: o carimbo do pedido é o da última separação concluída`, c.order.separadoEm.getTime() === c.concluidaEm!.getTime());
    }
    const carimbadosSemSeparacao = await db.order.count({ where: { companyId: loja.id, separadoEm: { not: null }, separacoes: { none: { concluidaEm: { not: null } } } } });
    check("nenhum pedido com carimbo de separado sem separação concluída", carimbadosSemSeparacao === 0, String(carimbadosSemSeparacao));
    const penduradas = await db.separacao.count({ where: { companyId: loja.id, concluidaEm: null, descartadaEm: null, order: { status: { notIn: [...STATUS_NA_FILA] } } } });
    check("nenhuma separação em andamento em pedido que já saiu da fila", penduradas === 0, String(penduradas));
  }
  console.log(`\n${ruim === 0 ? "✅" : "❌"} ${ok} conferências certas, ${ruim} divergentes`);
}
main().then(() => process.exit(ruim ? 1 : 0)).catch((e) => { console.error(e); process.exit(1); });
