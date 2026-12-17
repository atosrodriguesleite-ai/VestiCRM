// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GradeDePecas } from "@/components/pedido/grade-de-pecas";
import { precoSugeridoDoTamanho } from "@/lib/orders";

/**
 * A GRADE DE MONTAR PEDIDO COM PREÇO POR TAMANHO (RN-118, etapa 3) — o
 * comportamento: cada coluna diz quanto custa, o cabeçalho diz a faixa e o
 * total soma cada tamanho pelo preço dele. E a peça comum não muda de tela.
 */
afterEach(cleanup);

const variantes = [
  { id: "u-preto", color: "Preto", size: "Único", stock: 9, retailPrice: null, wholesalePrice: null },
  { id: "p-preto", color: "Preto", size: "Plus", stock: 9, retailPrice: 89.9, wholesalePrice: 60 },
  { id: "u-branco", color: "Branco", size: "Único", stock: 9, retailPrice: null, wholesalePrice: null },
  { id: "p-branco", color: "Branco", size: "Plus", stock: 9, retailPrice: 89.9, wholesalePrice: 60 },
];
const top = { id: "top", name: "Top Kesia", sku: "TOP", images: [], retailPrice: 79.9, wholesalePrice: 50, variants: variantes };

function montar(produto = top) {
  const aoAplicar = vi.fn();
  render(
    <GradeDePecas
      produto={produto}
      quantidadesIniciais={new Map()}
      precoUnitario={(_q, id) => precoSugeridoDoTamanho(produto, produto.variants.find((v) => v.id === id))}
      jaNoPedido={false}
      onCancelar={() => {}}
      onAplicar={aoAplicar}
    />
  );
  return { aoAplicar };
}

const sóTexto = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ");

describe("grade com preço por tamanho", () => {
  it("cada coluna diz o preço do tamanho e o cabeçalho diz a faixa", () => {
    montar();
    const precos = screen.getAllByTestId("preco-da-coluna").map((e) => sóTexto(e));
    expect(precos).toHaveLength(2);
    expect(precos.some((p) => /R\$\s?50$/.test(p))).toBe(true);
    expect(precos.some((p) => /R\$\s?60$/.test(p))).toBe(true);
    expect(sóTexto(document.body)).toMatch(/R\$\s?50 a R\$\s?60/);
  });

  it("o total soma cada tamanho pelo preço DELE", () => {
    montar();
    fireEvent.change(screen.getByLabelText("Quantidade Preto Único"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Quantidade Preto Plus"), { target: { value: "2" } });
    // 1 × 50 + 2 × 60
    expect(sóTexto(document.body)).toMatch(/3 peças · R\$\s?170/);
  });

  it("peça sem preço por tamanho: nenhuma coluna ganha preço, um número só no cabeçalho", () => {
    montar({ ...top, variants: variantes.map((v) => ({ ...v, retailPrice: null, wholesalePrice: null })) });
    expect(screen.queryAllByTestId("preco-da-coluna")).toHaveLength(0);
    expect(sóTexto(document.body)).not.toMatch(/R\$\s?50 a /);
  });
});
