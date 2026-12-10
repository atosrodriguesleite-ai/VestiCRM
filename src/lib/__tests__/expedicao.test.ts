// Guarda RN-115
/**
 * O PLANO DE ENVIO DA EXPEDIÇÃO — a régua (dias esperando, previsão,
 * transportadora) e a porta que grava. O que só o banco prova (a coluna, o
 * recorte de verdade) está em `scripts/e2e-plano-de-envio.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  destinoCurto,
  diaParaTela,
  diasEsperando,
  fraseDaMudanca,
  lerPrevisaoDeEnvio,
  lerTransportadora,
  contarVisoes,
  somarParaProducao,
  VISOES,
  nivelDaEspera,
  pertenceAVisao,
  pagoHoje,
  situacaoDaPrevisao,
  textoDaEspera,
} from "@/lib/etiquetas/expedicao-regra";

const estado = vi.hoisted(() => ({
  pedido: null as null | { status: string; previsaoEnvioEm: Date | null; transportadoraPrevista: string | null },
  buscas: [] as Record<string, unknown>[],
  gravacoes: [] as { where: Record<string, unknown>; data: Record<string, unknown> }[],
  eventos: [] as { orderId: string; type: string; description: string; userId: string }[],
  saiuNoMeio: false,
  travas: 0,
}));

vi.mock("@/lib/db", () => {
  const tx = {
    $executeRaw: vi.fn(async () => {
      estado.travas += 1;
      return 1;
    }),
    order: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        estado.buscas.push(where);
        return estado.pedido;
      }),
      updateMany: vi.fn(async (a: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (estado.saiuNoMeio) return { count: 0 };
        estado.gravacoes.push(a);
        return { count: 1 };
      }),
    },
    orderEvent: { create: vi.fn(async ({ data }: { data: (typeof estado.eventos)[number] }) => estado.eventos.push(data)) },
  };
  return { db: { $transaction: async (f: (t: typeof tx) => unknown) => f(tx) } };
});

import { gravarPlanoDeEnvio } from "@/lib/etiquetas/expedicao";
import type { SessionUser } from "@/lib/auth";

const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
// 10/12/2026, 15h em São Paulo
const AGORA = new Date("2026-12-10T18:00:00.000Z");
const vendedora = { id: "u1", companyId: "lojaA", role: "SELLER", name: "Nivia" } as unknown as SessionUser;
const gerente = { id: "u2", companyId: "lojaA", role: "MANAGER", name: "Atos" } as unknown as SessionUser;

beforeEach(() => {
  estado.pedido = { status: "PAGO", previsaoEnvioEm: null, transportadoraPrevista: null };
  estado.buscas = [];
  estado.gravacoes = [];
  estado.eventos = [];
  estado.saiuNoMeio = false;
  estado.travas = 0;
});

describe("RN-115: há quanto tempo o pedido está pago e parado", () => {
  it("conta pelo calendário de São Paulo, não por blocos de 24 horas", () => {
    // pago ontem às 23h de SP, olhado hoje às 8h de SP: 9 horas, mas é "há 1 dia"
    expect(diasEsperando(new Date("2026-12-10T02:00:00.000Z"), new Date("2026-12-10T11:00:00.000Z"))).toBe(1);
    // pago às 22h de SP do dia 7 (já é dia 8 em UTC) → conta do dia 7
    expect(diasEsperando(new Date("2026-12-08T01:00:00.000Z"), AGORA)).toBe(3);
    expect(diasEsperando(new Date("2026-12-10T13:00:00.000Z"), AGORA)).toBe(0);
  });

  it("sem data de pagamento não inventa espera; relógio adiantado não vira negativo", () => {
    expect(diasEsperando(null, AGORA)).toBeNull();
    expect(textoDaEspera(null)).toBeNull();
    expect(nivelDaEspera(null)).toBe("ok");
    expect(diasEsperando(new Date("2026-12-11T18:00:00.000Z"), AGORA)).toBe(0);
  });

  it("2 dias é atenção, 3 ou mais é alerta — e o texto diz", () => {
    expect([0, 1, 2, 3, 9].map(nivelDaEspera)).toEqual(["ok", "ok", "atencao", "alerta", "alerta"]);
    expect(textoDaEspera(0)).toBe("pago hoje");
    expect(textoDaEspera(1)).toBe("esperando há 1 dia útil");
    expect(textoDaEspera(3)).toBe("esperando há 3 dias úteis");
  });

  it("conta só DIAS ÚTEIS (segunda a sexta): o fim de semana não acende a cor", () => {
    const em = (dia: string) => new Date(`${dia}T15:00:00.000Z`); // meio-dia de SP
    // 04/12/2026 é sexta; 07/12 é segunda
    expect(diasEsperando(em("2026-12-04"), em("2026-12-05"))).toBe(0); // sexta → sábado
    expect(diasEsperando(em("2026-12-04"), em("2026-12-06"))).toBe(0); // sexta → domingo
    expect(diasEsperando(em("2026-12-04"), em("2026-12-07"))).toBe(1); // sexta → segunda
    expect(diasEsperando(em("2026-12-05"), em("2026-12-07"))).toBe(1); // sábado → segunda
    expect(diasEsperando(em("2026-12-06"), em("2026-12-07"))).toBe(1); // domingo → segunda
    expect(diasEsperando(em("2026-12-03"), em("2026-12-08"))).toBe(3); // quinta → terça
    expect(diasEsperando(em("2026-12-04"), em("2026-12-18"))).toBe(10); // duas semanas cheias
    expect(diasEsperando(em("2026-11-25"), em("2026-12-10"))).toBe(11);
    // em dias corridos sexta → segunda seria 3 (vermelho); em úteis é 1 (sem cor)
    expect(nivelDaEspera(diasEsperando(em("2026-12-04"), em("2026-12-07")))).toBe("ok");
  });

  it("zero dias úteis só é 'pago hoje' quando o pagamento é de hoje", () => {
    const sexta = new Date("2026-12-04T15:00:00.000Z");
    const sabado = new Date("2026-12-05T15:00:00.000Z");
    expect(pagoHoje(sexta, sexta)).toBe(true);
    expect(pagoHoje(sexta, sabado)).toBe(false);
    expect(pagoHoje(null, sabado)).toBe(false);
    expect(textoDaEspera(0, pagoHoje(sexta, sabado))).toBe("pago há menos de 1 dia útil");
    expect(textoDaEspera(0, pagoHoje(sexta, sexta))).toBe("pago hoje");
  });
});

describe("RN-115: a previsão de envio", () => {
  it("vencida, hoje ou no prazo — pelo dia de São Paulo", () => {
    expect(situacaoDaPrevisao(null, AGORA)).toBeNull();
    expect(situacaoDaPrevisao("2026-12-09", AGORA)).toBe("vencida");
    expect(situacaoDaPrevisao("2026-12-10", AGORA)).toBe("hoje");
    expect(situacaoDaPrevisao("2026-12-11", AGORA)).toBe("no-prazo");
    // 22h de SP do dia 10 já é dia 11 em UTC: a previsão do dia 10 ainda é HOJE
    expect(situacaoDaPrevisao("2026-12-10", new Date("2026-12-11T01:00:00.000Z"))).toBe("hoje");
  });

  it("grava o DIA ao meio-dia UTC; vazio tira; recusa dia que não existe, passado e ano errado", () => {
    const boa = lerPrevisaoDeEnvio("2026-12-12", AGORA);
    expect(boa).toEqual({ ok: true, data: new Date("2026-12-12T12:00:00.000Z"), dia: "2026-12-12" });
    expect(lerPrevisaoDeEnvio("2026-12-10", AGORA).ok).toBe(true); // hoje vale
    expect(lerPrevisaoDeEnvio("", AGORA)).toEqual({ ok: true, data: null, dia: null });
    expect(lerPrevisaoDeEnvio(null, AGORA)).toEqual({ ok: true, data: null, dia: null });
    // a que já está gravada passa mesmo vencida; dia que não existe, nunca
    expect(lerPrevisaoDeEnvio("2026-12-08", AGORA, "2026-12-08").ok).toBe(true);
    expect(lerPrevisaoDeEnvio("2026-02-30", AGORA, "2026-02-30").ok).toBe(false);
    for (const torta of ["2026-02-30", "12/12/2026", "amanhã", "2026-12-09", "2028-12-12"]) {
      expect(lerPrevisaoDeEnvio(torta, AGORA).ok, torta).toBe(false);
    }
  });

  it("na tela o ano só aparece quando não é o de agora", () => {
    expect(diaParaTela("2026-12-12", AGORA)).toBe("12/12");
    expect(diaParaTela("2027-01-05", AGORA)).toBe("05/01/2027");
  });
});

describe("RN-115: a transportadora e o destino", () => {
  it("texto livre arrumado, com teto; vazio tira", () => {
    expect(lerTransportadora("  Jadlog   expresso ")).toEqual({ ok: true, nome: "Jadlog expresso" });
    expect(lerTransportadora("Ônibus\t/\u200b excursão")).toEqual({ ok: true, nome: "Ônibus / excursão" });
    expect(lerTransportadora("   ")).toEqual({ ok: true, nome: null });
    expect(lerTransportadora(null)).toEqual({ ok: true, nome: null });
    expect(lerTransportadora("x".repeat(41)).ok).toBe(false);
    expect(lerTransportadora("x".repeat(40)).ok).toBe(true);
  });

  it("destino curto: cidade/UF, só um deles, ou nada", () => {
    expect(destinoCurto("Caruaru", "PE")).toBe("Caruaru/PE");
    expect(destinoCurto(null, "PE")).toBe("PE");
    expect(destinoCurto(" ", null)).toBeNull();
  });
});

describe("RN-115: o que vai para o histórico do pedido", () => {
  const vazio = { previsao: null, transportadora: null };
  it("diz só o que mudou, com o antes, e quem mudou; nada mudou não registra", () => {
    expect(fraseDaMudanca(vazio, { previsao: "2026-12-12", transportadora: "Jadlog" }, "Nivia", AGORA)).toBe(
      "Expedição — previsão de envio 12/12; transportadora Jadlog, por Nivia"
    );
    expect(fraseDaMudanca({ previsao: "2026-12-12", transportadora: "Jadlog" }, { previsao: "2026-12-14", transportadora: "Jadlog" }, "Nivia", AGORA)).toBe(
      "Expedição — previsão de envio 14/12 (era 12/12), por Nivia"
    );
    expect(fraseDaMudanca({ previsao: "2026-12-12", transportadora: "Jadlog" }, vazio, "Nivia", AGORA)).toBe(
      "Expedição — previsão de envio retirada (era 12/12); transportadora retirada (era Jadlog), por Nivia"
    );
    expect(fraseDaMudanca(vazio, vazio, "Nivia", AGORA)).toBeNull();
  });
});

describe("RN-115: a porta que grava o plano", () => {
  it("grava os dois campos, condicionado ao status na loja, e registra no histórico com quem fez", async () => {
    const r = await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-12-12", transportadora: " Jadlog " }, AGORA);
    expect(r).toEqual({ ok: true, previsao: "2026-12-12", transportadora: "Jadlog" });
    expect(estado.gravacoes).toHaveLength(1);
    expect(estado.travas).toBe(1); // a fila por pedido da Separação
    expect(estado.gravacoes[0].where).toMatchObject({ id: "p1", companyId: "lojaA", status: { in: ["PAGO", "EM_PRODUCAO", "SEPARACAO"] } });
    expect(estado.gravacoes[0].data).toEqual({ previsaoEnvioEm: new Date("2026-12-12T12:00:00.000Z"), transportadoraPrevista: "Jadlog" });
    expect(estado.eventos).toEqual([
      { orderId: "p1", type: "ENVIO", description: "Expedição — previsão de envio 12/12; transportadora Jadlog, por Atos", userId: "u2" },
    ]);
  });

  it("a vendedora só alcança os pedidos DELA (RN-007) e toda busca leva a loja (RN-013)", async () => {
    await gravarPlanoDeEnvio(vendedora, "p1", { transportadora: "Correios PAC" }, AGORA);
    expect(estado.buscas[0]).toMatchObject({ id: "p1", companyId: "lojaA", sellerId: "u1" });
    estado.pedido = null; // fora do recorte: o banco não devolve
    expect(await gravarPlanoDeEnvio(vendedora, "p2", { transportadora: "Correios PAC" }, AGORA)).toEqual({ erro: "Pedido não encontrado.", status: 404 });
    expect(estado.gravacoes).toHaveLength(1);
  });

  it("campo ausente fica como está; null tira só aquele", async () => {
    estado.pedido = { status: "SEPARACAO", previsaoEnvioEm: new Date("2026-12-12T12:00:00.000Z"), transportadoraPrevista: "Jadlog" };
    const r = await gravarPlanoDeEnvio(gerente, "p1", { transportadora: null }, AGORA);
    expect(r).toEqual({ ok: true, previsao: "2026-12-12", transportadora: null });
    expect(estado.gravacoes[0].data).toEqual({ transportadoraPrevista: null });
    expect(estado.eventos[0].description).toBe("Expedição — transportadora retirada (era Jadlog), por Atos");
  });

  it("nada mudou: não grava e não suja o histórico", async () => {
    estado.pedido = { status: "PAGO", previsaoEnvioEm: new Date("2026-12-12T12:00:00.000Z"), transportadoraPrevista: "Jadlog" };
    const r = await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-12-12", transportadora: "Jadlog" }, AGORA);
    expect(r).toEqual({ ok: true, previsao: "2026-12-12", transportadora: "Jadlog" });
    expect(estado.gravacoes).toHaveLength(0);
    expect(estado.eventos).toHaveLength(0);
  });

  it("pedido que já saiu da loja, ou que saiu no meio, não ganha plano nem registro", async () => {
    for (const status of ["ENVIADO", "ENTREGUE", "CANCELADO", "ORCAMENTO", "AGUARDANDO_PAGAMENTO"]) {
      estado.pedido = { status, previsaoEnvioEm: null, transportadoraPrevista: null };
      const r = await gravarPlanoDeEnvio(gerente, "p1", { transportadora: "Jadlog" }, AGORA);
      expect("erro" in r && r.status, status).toBe(409);
    }
    estado.pedido = { status: "PAGO", previsaoEnvioEm: null, transportadoraPrevista: null };
    estado.saiuNoMeio = true;
    const r = await gravarPlanoDeEnvio(gerente, "p1", { transportadora: "Jadlog" }, AGORA);
    expect("erro" in r && r.status).toBe(409);
    expect(estado.gravacoes).toHaveLength(0);
    expect(estado.eventos).toHaveLength(0);
  });

  it("entrada torta é recusada: a forma antes de tocar o banco, o dia que já passou sem gravar nada", async () => {
    expect((await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-02-30" }, AGORA) as { status: number }).status).toBe(400);
    expect((await gravarPlanoDeEnvio(gerente, "p1", { transportadora: "x".repeat(60) }, AGORA) as { status: number }).status).toBe(400);
    expect(estado.buscas).toHaveLength(0);
    const r = await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-12-01" }, AGORA);
    expect("erro" in r && r.status).toBe(400);
    expect(estado.gravacoes).toHaveLength(0);
    expect(estado.eventos).toHaveLength(0);
  });

  it("pedido com a previsão VENCIDA: dá para trocar a transportadora, e a mesma data reenviada não é recusada (achado da revisão)", async () => {
    estado.pedido = { status: "PAGO", previsaoEnvioEm: new Date("2026-12-08T12:00:00.000Z"), transportadoraPrevista: null };
    const r = await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-12-08", transportadora: "Jadlog" }, AGORA);
    expect(r).toEqual({ ok: true, previsao: "2026-12-08", transportadora: "Jadlog" });
    expect(estado.eventos[0].description).toBe("Expedição — transportadora Jadlog, por Atos");
    // mas OUTRA data no passado continua recusada
    const outra = await gravarPlanoDeEnvio(gerente, "p1", { previsao: "2026-12-09" }, AGORA);
    expect("erro" in outra && outra.status).toBe(400);
  });
});

describe("RN-115: as portas e a folha", () => {
  it("a rota do plano e a folha impressa passam pela porteira do módulo (a da Separação)", () => {
    expect(ler("src/app/api/etiquetas/separacao/[orderId]/envio/route.ts")).toContain("porteiraEtiquetas()");
    const folha = ler("src/app/folha-de-expedicao/page.tsx");
    expect(folha).toContain("porteiraEtiquetasTela()");
    // a folha lê pela MESMA régua da fila (status, RN-007), não por consulta própria
    expect(folha).toContain("pedidosNaLoja(user");
    expect(folha).not.toContain("db.order");
  });

  it("os cartões do topo contam pela MESMA régua da lista que abrem", () => {
    // AGORA = quinta 10/12/2026
    const l = (x: Partial<{ pagoEm: string | null; separadoEm: string | null; naLoja: boolean; saiu: boolean; previsaoEnvio: string | null }>) => ({
      pagoEm: "2026-12-10T12:00:00.000Z",
      separadoEm: null,
      naLoja: true,
      saiu: false,
      previsaoEnvio: null,
      ...x,
    });
    const linhas = [
      l({}), // pago hoje, a separar
      l({ pagoEm: "2026-12-07T15:00:00.000Z" }), // 3 dias úteis: parado
      l({ previsaoEnvio: "2026-12-10" }), // sai hoje
      l({ previsaoEnvio: "2026-12-08", separadoEm: "2026-12-09T15:00:00.000Z" }), // separado, previsão vencida
      l({ previsaoEnvio: "2026-12-11" }), // sai amanhã
      l({ naLoja: false, saiu: true, separadoEm: "2026-12-09T15:00:00.000Z", previsaoEnvio: "2026-12-08", pagoEm: "2026-12-01T15:00:00.000Z" }), // já saiu
      // separado e depois CANCELADO: não está na loja e não saiu — não é "enviado"
      l({ naLoja: false, saiu: false, separadoEm: "2026-12-09T15:00:00.000Z" }),
    ];
    const conta = contarVisoes(linhas, AGORA);
    expect(conta).toEqual({ separar: 4, producao: 0, aguardando: 1, hoje: 2, parados: 1, enviados: 1 });
    for (const v of VISOES)
      expect(linhas.filter((x) => pertenceAVisao(x, v, AGORA)).length).toBe(conta[v]);
    // o que já saiu não é "parado" nem "sai hoje", por mais velho que seja
    expect(pertenceAVisao(linhas[5], "parados", AGORA)).toBe(false);
    expect(pertenceAVisao(linhas[5], "hoje", AGORA)).toBe(false);
    // o cancelado depois de separado não entra em visão nenhuma
    for (const v of VISOES) expect(pertenceAVisao(linhas[6], v, AGORA)).toBe(false);
  });

  // RN-116 (o guardião declarado é etiquetas-separacao.test.ts)
  it("RN-116: o pedido que SÓ espera a produção sai de 'A separar'; o que ainda tem peça para separar fica nas duas", () => {
    const l = (producao: { total: number; soFaltaEla: boolean } | null, x: object = {}) => ({
      pagoEm: "2026-12-10T12:00:00.000Z",
      separadoEm: null as string | null,
      naLoja: true,
      saiu: false,
      previsaoEnvio: null,
      producao,
      ...x,
    });
    const soEspera = l({ total: 4, soFaltaEla: true });
    const aindaSepara = l({ total: 2, soFaltaEla: false });
    expect(pertenceAVisao(soEspera, "separar", AGORA)).toBe(false);
    expect(pertenceAVisao(soEspera, "producao", AGORA)).toBe(true);
    expect(pertenceAVisao(aindaSepara, "separar", AGORA)).toBe(true);
    expect(pertenceAVisao(aindaSepara, "producao", AGORA)).toBe(true);
    expect(pertenceAVisao(l(null), "producao", AGORA)).toBe(false);
    // separado antes e aberto de novo: a peça passada ali também aparece
    expect(pertenceAVisao(l({ total: 1, soFaltaEla: false }, { separadoEm: "2026-12-09T15:00:00.000Z" }), "producao", AGORA)).toBe(true);
    // saiu da loja (cancelado): não está em produção para ninguém
    expect(pertenceAVisao(l({ total: 4, soFaltaEla: true }, { naLoja: false }), "producao", AGORA)).toBe(false);
    expect(contarVisoes([soEspera, aindaSepara, l(null)], AGORA)).toMatchObject({ separar: 2, producao: 2 });
    // a mesma peça em dois pedidos é UMA linha, com o total e os pedidos
    const soma = somarParaProducao([
      { id: "a", numero: "#10", cliente: "Ana", producao: { pecas: [{ variantId: "v1", rotulo: "Regata", detalhe: "Preto · M", quantidade: 4 }] } },
      { id: "b", numero: "#11", cliente: "Bia", producao: { pecas: [{ variantId: "v1", rotulo: "Regata", detalhe: "Preto · M", quantidade: 3 }, { variantId: "v0", rotulo: "Baby Look", detalhe: "Azul · P", quantidade: 1 }] } },
      { id: "c", numero: "#12", cliente: "Cris", producao: null },
    ]);
    expect(soma.map((p) => [p.rotulo, p.quantidade, p.pedidos.map((o) => `${o.numero}:${o.quantidade}`).join(",")])).toEqual([
      ["Baby Look", 1, "#11:1"],
      ["Regata", 7, "#10:4,#11:3"],
    ]);
  });

  it("a tela (navegador) importa só a regra pura, nunca o arquivo com banco", () => {
    for (const tela of ["src/app/(app)/separacao/separacao-view.tsx", "src/app/(app)/separacao/plano-de-envio.tsx", "src/app/(app)/separacao/papeis-do-envio.tsx"]) {
      const src = ler(tela);
      expect(src).not.toMatch(/from "@\/lib\/etiquetas\/(expedicao|separacao)"/);
    }
  });

  it("a migração só acrescenta duas colunas nulas", () => {
    const mig = ler("prisma/migrations/20261210100000_plano_de_envio/migration.sql");
    expect(mig).toContain('ADD COLUMN "previsaoEnvioEm" TIMESTAMP(3)');
    expect(mig).toContain('ADD COLUMN "transportadoraPrevista" TEXT');
    expect(mig).not.toMatch(/NOT NULL|DROP|CONCURRENTLY/);
  });
});
