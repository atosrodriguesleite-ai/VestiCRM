/**
 * PROVA DE PONTA A PONTA — apagar as conversas de uma loja (RN-114).
 *
 * Roda contra um Postgres DE VERDADE (nunca o de produção): o que precisa de
 * prova aqui é a CASCATA do banco — mensagem some com a conversa, pedido só
 * perde o vínculo, cliente fica — e o recorte por loja, que banco simulado
 * não prova.
 *
 *   DATABASE_URL="postgresql://postgres:postgres@localhost:5433/vesticrm" npx tsx scripts/e2e-apagar-conversas.ts
 *
 * Cria as próprias lojas de teste e as apaga no fim.
 */
import { db } from "@/lib/db";
import {
  apagarEtapaDeConversas,
  contarConversasDaLoja,
} from "@/lib/comm/apagar-conversas";

const ok = (t: string) => console.log(`  ✅ ${t}`);
const falha = (t: string) => {
  console.log(`  ❌ ${t}`);
  process.exitCode = 1;
};
const igual = (a: unknown, b: unknown, t: string) =>
  JSON.stringify(a) === JSON.stringify(b)
    ? ok(t)
    : falha(`${t} — veio ${JSON.stringify(a)}, esperado ${JSON.stringify(b)}`);

async function main() {
  const marca = Date.now();
  const lojaA = await db.company.create({
    data: { name: `Loja Limpa ${marca}`, slug: `loja-limpa-${marca}` },
  });
  const lojaB = await db.company.create({
    data: { name: `Loja Vizinha ${marca}`, slug: `loja-vizinha-${marca}` },
  });

  let n = 0;
  const cliente = (companyId: string) =>
    db.customer.create({
      data: { companyId, name: `Cliente ${++n}`, phone: `55119${String(marca).slice(-7)}${n}` },
    });

  try {
    // ---- Loja A: 250 conversas (abertas e encerradas), com mensagens ----
    const TOTAL = 250;
    const clientesA: string[] = [];
    for (let i = 0; i < TOTAL; i++) clientesA.push((await cliente(lojaA.id)).id);
    await db.conversation.createMany({
      data: clientesA.map((customerId, i) => ({
        companyId: lojaA.id,
        customerId,
        status: i % 5 === 0 ? ("CLOSED" as const) : ("OPEN" as const),
      })),
    });
    const convsA = await db.conversation.findMany({
      where: { companyId: lojaA.id },
      select: { id: true, customerId: true },
    });
    await db.message.createMany({
      data: convsA.flatMap((c) => [
        { conversationId: c.id, direction: "IN" as const, body: "Pedido do catálogo" },
        { conversationId: c.id, direction: "OUT" as const, body: "Oi!" },
      ]),
    });
    // uma mensagem RESPONDENDO outra (auto-referência) e com mídia em data-URL
    const primeira = await db.message.findFirstOrThrow({ where: { conversationId: convsA[0].id } });
    await db.message.create({
      data: {
        conversationId: convsA[0].id,
        direction: "IN",
        body: "📷 Imagem",
        mediaType: "IMAGE",
        mediaUrl: "data:image/jpeg;base64,QUJDRA==",
        replyToId: primeira.id,
      },
    });
    // um pedido LIGADO à conversa: tem que ficar, só sem o vínculo
    const pedido = await db.order.create({
      data: {
        companyId: lojaA.id,
        customerId: convsA[0].customerId,
        conversationId: convsA[0].id,
        number: 1,
        status: "PAGO",
        total: 100,
        netTotal: 100,
        subtotal: 100,
      },
    });

    // ---- Loja B (vizinha): não pode perder nada ----
    const kB = await cliente(lojaB.id);
    const convB = await db.conversation.create({ data: { companyId: lojaB.id, customerId: kB.id } });
    await db.message.create({ data: { conversationId: convB.id, direction: "IN", body: "Oi" } });

    console.log("\n1) A contagem que a confirmação mostra");
    const corte = new Date();
    igual(
      await contarConversasDaLoja(lojaA.id, corte),
      { conversas: TOTAL, mensagens: TOTAL * 2 + 1 },
      "250 conversas e 501 mensagens",
    );

    // a cliente que escreve DURANTE a limpeza: conversa criada depois do corte
    await new Promise((r) => setTimeout(r, 20));
    const kNova = await cliente(lojaA.id);
    const convNova = await db.conversation.create({
      data: { companyId: lojaA.id, customerId: kNova.id },
    });
    await db.message.create({ data: { conversationId: convNova.id, direction: "IN", body: "Cheguei agora" } });

    // a cliente ANTIGA que escreve durante a limpeza: a conversa é de antes
    // do corte, a mensagem é de depois — tem que ficar, com a mensagem
    const antigaViva = convsA[TOTAL - 1].id;
    await db.message.create({ data: { conversationId: antigaViva, direction: "IN", body: "Quero fechar o pedido" } });
    await db.conversation.update({
      where: { id: antigaViva },
      data: { lastInboundAt: new Date(), lastMessageAt: new Date() },
    });
    // um aviso do sino apontando para uma conversa que vai ser apagada
    const dona = await db.user.create({
      data: { companyId: lojaA.id, name: "Dona", email: `dona-${marca}@teste.local`, passwordHash: "x", role: "ADMIN" },
    });
    const aviso = await db.notification.create({
      data: { companyId: lojaA.id, userId: dona.id, type: "PEDIDO", title: "Novo pedido", convId: convsA[0].id },
    });

    console.log("\n2) Em etapas: sem tempo nenhum, ainda assim um lote por etapa");
    const e1 = await apagarEtapaDeConversas(lojaA.id, corte, { orcamentoMs: 0, porLote: 100 });
    igual([e1.apagadas, e1.restam], [100, 149], "1ª etapa: apagou 100, restam 149");
    const e2 = await apagarEtapaDeConversas(lojaA.id, corte, { orcamentoMs: 0, porLote: 100 });
    igual([e2.apagadas, e2.restam], [100, 49], "2ª etapa: apagou 100, restam 49");
    const e3 = await apagarEtapaDeConversas(lojaA.id, corte, { orcamentoMs: 0, porLote: 100 });
    igual([e3.apagadas, e3.restam, e3.poupadas], [49, 0, 1], "3ª etapa: apagou 49, terminou, 1 poupada");
    const e4 = await apagarEtapaDeConversas(lojaA.id, corte);
    igual([e4.apagadas, e4.restam], [0, 0], "repetir depois de terminar não apaga nada");

    console.log("\n3) O que saiu e o que ficou na loja limpa");
    igual(
      (await db.conversation.findMany({ where: { companyId: lojaA.id }, select: { id: true } }))
        .map((c) => c.id)
        .sort(),
      [convNova.id, antigaViva].sort(),
      "sobraram a conversa que nasceu DEPOIS do corte e a antiga que recebeu mensagem no meio",
    );
    igual(
      await db.message.count({ where: { conversationId: antigaViva, body: "Quero fechar o pedido" } }),
      1,
      "a mensagem que a cliente mandou durante a limpeza está lá",
    );
    igual(
      await db.message.count({
        where: { conversationId: { in: convsA.map((c) => c.id).filter((id) => id !== antigaViva) } },
      }),
      0,
      "nenhuma mensagem órfã das conversas apagadas",
    );
    igual(
      (await db.notification.findUnique({ where: { id: aviso.id }, select: { convId: true } }))?.convId ?? null,
      null,
      "o aviso do sino ficou, sem apontar para a conversa que não existe mais",
    );
    igual(
      await db.customer.count({ where: { companyId: lojaA.id } }),
      TOTAL + 1,
      "todas as clientes continuam cadastradas",
    );
    const pedidoDepois = await db.order.findUnique({
      where: { id: pedido.id },
      select: { status: true, total: true, conversationId: true },
    });
    igual(
      pedidoDepois && { status: pedidoDepois.status, total: Number(pedidoDepois.total), conversationId: pedidoDepois.conversationId },
      { status: "PAGO", total: 100, conversationId: null },
      "o pedido ficou, pago e com o valor, só sem o vínculo com a conversa",
    );

    console.log("\n4) A loja vizinha não perdeu nada");
    igual(await db.conversation.count({ where: { companyId: lojaB.id } }), 1, "a conversa da vizinha ficou");
    igual(await db.message.count({ where: { conversationId: convB.id } }), 1, "a mensagem da vizinha ficou");
    const eB = await apagarEtapaDeConversas(lojaA.id, new Date());
    igual(eB.apagadas, 2, "limpar a loja A de novo leva só as duas conversas DELA");
    igual(await db.conversation.count({ where: { companyId: lojaB.id } }), 1, "e a vizinha segue intacta");
  } finally {
    await db.company.deleteMany({ where: { id: { in: [lojaA.id, lojaB.id] } } });
    await db.$disconnect();
  }
  console.log(process.exitCode ? "\n❌ Falhou" : "\n✅ Tudo conferido");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
