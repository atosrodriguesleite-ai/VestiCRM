// Guarda RN-117
/**
 * PEÇA PRONTA E A TV DA PRODUÇÃO (RN-117): a expedição avisa que a peça
 * voltou da produção (pedido por pedido), o pedido volta para "A separar" e
 * a peça sai da tela da parede — mas a linha só FECHA na conferência.
 */
import { describe, expect, it } from "vitest";
import {
  aindaNaProducao,
  avaliarBipe,
  aplicarBipe,
  declararFalta,
  definirNaMao,
  lerItensDaSeparacao,
  marcarNaMao,
  marcarPronta,
  mesclarComGravado,
  passarParaProducao,
  podeConcluir,
  producaoDoPedido,
  resumoDaSeparacao,
  type ItemDaSeparacao,
} from "../etiquetas/separacao-regra";
import { contarVisoes, pertenceAVisao, somarParaProducao } from "../etiquetas/expedicao-regra";
import {
  avisoDaFalhaDaProducao,
  avisoDaPeca,
  corETamanho,
  montarProducaoDaTv,
  paginaDaTv,
  pecasNovas,
  tempoNaLista,
  type PedidoNaTv,
} from "../etiquetas/producao-tv-regra";
import { ean13Interno } from "../etiquetas/ean13";

const item = (id: string, pedida: number, x: Partial<ItemDaSeparacao> = {}): ItemDaSeparacao => ({
  variantId: id,
  rotulo: "Regata",
  detalhe: "Preto · M",
  codigo: ean13Interno(Number(id.replace(/\D/g, "")) || 1),
  pedida,
  bipada: 0,
  falta: 0,
  ...x,
});
const linha = (itens: ItemDaSeparacao[], id: string) => itens.find((i) => i.variantId === id)!;

describe("marcar como pronta", () => {
  it("vale para tudo que a linha tem na produção, e desmarcar zera", () => {
    const naProducao = passarParaProducao([item("v1", 5, { bipada: 2 })], "v1", 3);
    const pronta = marcarPronta(naProducao, "v1", true);
    expect(linha(pronta, "v1").pronta).toBe(3);
    expect(aindaNaProducao(linha(pronta, "v1"))).toBe(0);
    const desfeita = marcarPronta(pronta, "v1", false);
    expect(linha(desfeita, "v1").pronta).toBeUndefined();
    expect(linha(desfeita, "v1").producao).toBe(3);
  });

  it("linha sem nada na produção não fica pronta", () => {
    expect(linha(marcarPronta([item("v1", 5)], "v1", true), "v1").pronta).toBeUndefined();
  });

  it("PRONTA NÃO FECHA A LINHA: o pedido só conclui na conferência", () => {
    const itens = marcarPronta(passarParaProducao([item("v1", 2)], "v1", 2), "v1", true);
    expect(podeConcluir(itens)).toBe(false);
    const r = resumoDaSeparacao(itens);
    expect(r.prontas).toBe(2);
    // com peça pronta o pedido tem o que fazer agora: não é "só esperar"
    expect(r.soFaltaProducao).toBe(false);
  });

  it("a peça conferida (bipe) sai da produção E da pronta", () => {
    let itens = marcarPronta(passarParaProducao([item("v1", 2)], "v1", 2), "v1", true);
    const r = avaliarBipe(itens, itens[0].codigo);
    itens = aplicarBipe(itens, r);
    expect(linha(itens, "v1")).toMatchObject({ bipada: 1, producao: 1, pronta: 1 });
    itens = aplicarBipe(itens, avaliarBipe(itens, itens[0].codigo));
    expect(linha(itens, "v1").producao).toBeUndefined();
    expect(linha(itens, "v1").pronta).toBeUndefined();
    expect(podeConcluir(itens)).toBe(true);
  });

  it("a conferida na mão também consome a pronta primeiro", () => {
    // 3 na produção, 1 pronta... marcar pronta vale para todas; a parcial nasce da quantidade mudada
    const base = [item("v1", 3, { producao: 3, pronta: 1 })];
    const umaNaMao = definirNaMao(base, "v1", 1);
    expect(linha(umaNaMao, "v1")).toMatchObject({ naMao: 1, producao: 2 });
    expect(linha(umaNaMao, "v1").pronta).toBeUndefined();
    // o toque na linha que só espera a produção quer dizer "chegou": fecha tudo
    const tudo = marcarNaMao(marcarPronta(passarParaProducao([item("v2", 2)], "v2", 2), "v2", true), "v2", true);
    expect(linha(tudo, "v2")).toMatchObject({ naMao: 2 });
    expect(linha(tudo, "v2").pronta).toBeUndefined();
  });

  it("com peça livre na linha, o bipe consome a livre: a pronta fica", () => {
    let itens = [item("v1", 5, { producao: 2, pronta: 2 })];
    itens = aplicarBipe(itens, avaliarBipe(itens, itens[0].codigo));
    expect(linha(itens, "v1")).toMatchObject({ bipada: 1, producao: 2, pronta: 2 });
  });

  it("falta e quantidade diminuída tiram primeiro a que NÃO ficou pronta", () => {
    const base = [item("v1", 3, { producao: 3, pronta: 1 })];
    expect(linha(declararFalta(base, "v1", 1), "v1")).toMatchObject({ falta: 1, producao: 2, pronta: 1 });
    expect(linha(passarParaProducao(base, "v1", 1), "v1")).toMatchObject({ producao: 1, pronta: 1 });
    expect(linha(passarParaProducao(base, "v1", 0), "v1").pronta).toBeUndefined();
  });

  it("a pronta nunca passa do que está na produção — nem lida do banco, nem depois de o pedido mudar", () => {
    const lido = lerItensDaSeparacao(JSON.stringify([item("v1", 4, { producao: 2, pronta: 9, prontaEm: "2026-12-11T12:00:00.000Z" })]));
    expect(lido[0]).toMatchObject({ producao: 2, pronta: 2, prontaEm: "2026-12-11T12:00:00.000Z" });
    // o pedido diminuiu para 1 peça: produção e pronta cabem em 1
    const hoje = mesclarComGravado([item("v1", 1)], lido);
    expect(hoje[0]).toMatchObject({ producao: 1, pronta: 1 });
    // gravado sem produção não inventa pronta
    expect(lerItensDaSeparacao(JSON.stringify([{ ...item("v1", 4), pronta: 2 }]))[0].pronta).toBeUndefined();
  });
});

describe("o pedido com peça pronta volta para 'A separar'", () => {
  const esperando = passarParaProducao([item("v1", 2), item("v2", 1, { bipada: 1 })], "v1", 2);
  const base = { pagoEm: "2026-12-10T12:00:00.000Z", separadoEm: null, naLoja: true, saiu: false, previsaoEnvio: null };

  it("só esperando: fora de 'A separar'; com a peça pronta: dentro, e continua em 'Para produção'", () => {
    const antes = producaoDoPedido(esperando)!;
    expect(antes).toMatchObject({ total: 2, prontas: 0, nadaParaSeparar: true, soFaltaEla: true });
    expect(pertenceAVisao({ ...base, producao: antes }, "separar")).toBe(false);

    const depois = producaoDoPedido(marcarPronta(esperando, "v1", true))!;
    expect(depois).toMatchObject({ total: 2, prontas: 2, nadaParaSeparar: true, soFaltaEla: false });
    expect(pertenceAVisao({ ...base, producao: depois }, "separar")).toBe(true);
    expect(pertenceAVisao({ ...base, producao: depois }, "producao")).toBe(true);
    expect(contarVisoes([{ ...base, producao: depois }]).separar).toBe(1);
  });

  it("a soma para a produção tira a pronta do 'a fazer' e a conta à parte, pedido por pedido", () => {
    const peca = (quantidade: number, pronta: number) => ({ variantId: "v1", rotulo: "Regata", detalhe: "Preto · M", quantidade, pronta });
    const soma = somarParaProducao([
      { id: "a", numero: "#1", cliente: "Ana", producao: { pecas: [peca(3, 3)] } },
      { id: "b", numero: "#2", cliente: "Bia", producao: { pecas: [peca(2, 0)] } },
    ]);
    expect(soma).toHaveLength(1);
    expect(soma[0]).toMatchObject({ quantidade: 2, prontas: 3 });
    expect(soma[0].pedidos).toEqual([
      { id: "a", numero: "#1", cliente: "Ana", quantidade: 3, pronta: 3 },
      { id: "b", numero: "#2", cliente: "Bia", quantidade: 2, pronta: 0 },
    ]);
  });
});

describe("a TV da produção", () => {
  // quinta, 10/12/2026, 12h em São Paulo
  const AGORA = new Date("2026-12-10T15:00:00.000Z");
  const pedido = (id: string, x: Partial<PedidoNaTv>, pecas: { v: string; q: number; pronta?: number; detalhe?: string; desde?: string }[]): PedidoNaTv => ({
    id,
    numero: `#${id}`,
    pagoEm: "2026-12-10T12:00:00.000Z",
    previsaoEnvio: null,
    ...x,
    producao: {
      pecas: pecas.map((p) => ({ variantId: p.v, rotulo: "Regata", detalhe: p.detalhe ?? "Preto · M", quantidade: p.q, pronta: p.pronta ?? 0, desde: p.desde ?? null })),
    },
  });

  it("soma a mesma peça de vários pedidos, e a que já ficou pronta SAI da tela", () => {
    const { pecas, placar } = montarProducaoDaTv(
      [pedido("1", {}, [{ v: "v1", q: 4 }]), pedido("2", {}, [{ v: "v1", q: 3, pronta: 3 }]), pedido("3", {}, [{ v: "v1", q: 2 }, { v: "v2", q: 1, pronta: 1 }])],
      AGORA
    );
    expect(pecas).toHaveLength(1);
    expect(pecas[0]).toMatchObject({ quantidade: 6, modelo: "Regata", cor: "Preto", tamanho: "M" });
    expect(pecas[0].pedidos).toEqual([
      { numero: "#1", quantidade: 4 },
      { numero: "#3", quantidade: 2 },
    ]);
    expect(placar).toMatchObject({ pecas: 6, modelos: 1, pedidos: 2, prontas: 4 });
  });

  it("o que tem pressa vem primeiro: envio atrasado, envio hoje, depois o pago há mais tempo", () => {
    const { pecas, placar } = montarProducaoDaTv(
      [
        pedido("novo", {}, [{ v: "a", q: 1 }]),
        pedido("velho", { pagoEm: "2026-12-07T15:00:00.000Z" }, [{ v: "b", q: 2 }]), // 3 dias úteis
        pedido("hoje", { previsaoEnvio: "2026-12-10" }, [{ v: "c", q: 1 }]),
        pedido("atrasado", { previsaoEnvio: "2026-12-09" }, [{ v: "d", q: 5 }]),
      ],
      AGORA
    );
    expect(pecas.map((p) => p.chave)).toEqual(["d", "c", "b", "a"]);
    expect(avisoDaPeca(pecas[0])).toEqual({ texto: "ENVIO ATRASADO", tom: "alerta" });
    expect(avisoDaPeca(pecas[1])).toEqual({ texto: "SAI HOJE", tom: "alerta" });
    expect(avisoDaPeca(pecas[2])).toEqual({ texto: "3 DIAS ESPERANDO", tom: "alerta" });
    expect(avisoDaPeca(pecas[3])).toBeNull();
    expect(placar.urgentes).toBe(8);
    expect(placar.maisAntigo).toBe(3);
  });

  it("sem nada a fazer o placar é zero, não quebra", () => {
    expect(montarProducaoDaTv([], AGORA)).toEqual({ pecas: [], placar: { pecas: 0, modelos: 0, pedidos: 0, urgentes: 0, prontas: 0, maisAntigo: null } });
  });

  it("separa cor e tamanho do detalhe", () => {
    expect(corETamanho("Azul Marinho · G")).toEqual({ cor: "Azul Marinho", tamanho: "G" });
    expect(corETamanho("Único")).toEqual({ cor: "", tamanho: "Único" });
    // um pedaço só: vai para o quadrado do tamanho apenas se tiver cara de tamanho
    for (const t of ["PP", "GG", "XGG", "G1", "38", "38/40", "U"]) expect(corETamanho(t)).toEqual({ cor: "", tamanho: t });
    expect(corETamanho("Dourado")).toEqual({ cor: "Dourado", tamanho: "" });
    expect(corETamanho("")).toEqual({ cor: "", tamanho: "" });
  });

  it("páginas: a lista que não cabe se reveza e a página além do fim volta ao começo", () => {
    const itens = [1, 2, 3, 4, 5];
    expect(paginaDaTv(itens, 2, 0)).toEqual({ paginas: 3, pagina: 0, fatia: [1, 2] });
    expect(paginaDaTv(itens, 2, 2).fatia).toEqual([5]);
    expect(paginaDaTv(itens, 2, 3).pagina).toBe(0);
    expect(paginaDaTv([], 4, 7)).toEqual({ paginas: 1, pagina: 0, fatia: [] });
    expect(paginaDaTv(itens, 0, 0).fatia).toEqual([1]);
  });

  it("peça nova: só a que apareceu depois da primeira leitura", () => {
    expect(pecasNovas(null, ["a", "b"])).toEqual([]);
    expect(pecasNovas(["a"], ["a", "b"])).toEqual(["b"]);
  });

  it("há quanto tempo está na lista, e o aviso da falha", () => {
    expect(tempoNaLista("2026-12-10T14:59:30.000Z", AGORA)).toBe("entrou agora");
    expect(tempoNaLista("2026-12-10T14:20:00.000Z", AGORA)).toBe("na lista há 40 min");
    expect(tempoNaLista("2026-12-10T10:00:00.000Z", AGORA)).toBe("na lista há 5 h");
    expect(tempoNaLista("2026-12-08T10:00:00.000Z", AGORA)).toBe("na lista há 2 dias");
    expect(tempoNaLista(null, AGORA)).toBeNull();
    expect(avisoDaFalhaDaProducao(401)).toMatch(/sessão venceu/);
    expect(avisoDaFalhaDaProducao(404)).toMatch(/não está mais disponível/);
    expect(avisoDaFalhaDaProducao(null)).toBe("sem conexão");
  });
});
