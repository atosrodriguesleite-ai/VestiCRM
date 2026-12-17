// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { NewOrderButton } from "@/app/(app)/pedidos/new-order";

/**
 * NOVO PEDIDO COM PREÇO POR TAMANHO (RN-118, etapa 3) — o comportamento na
 * conferência: cada tamanho tem o campo de preço dele, e o campo NÃO some
 * quando o número digitado passa por um valor igual ao do outro tamanho.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const top = {
  id: "top",
  name: "Top Kesia",
  sku: "TOP",
  category: "Tops",
  retailPrice: 79.9,
  wholesalePrice: 50,
  images: [],
  variants: [
    { id: "u", color: "Preto", size: "Único", stock: 9, retailPrice: null, wholesalePrice: null },
    { id: "p", color: "Preto", size: "Plus", stock: 9, retailPrice: 89.9, wholesalePrice: 60 },
  ],
};

describe("Novo pedido: preço por tamanho na conferência", () => {
  it("cada tamanho entra com o preço dele, e o campo por linha fica enquanto se digita", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          String(url).includes("/api/products")
            ? [top]
            : [{ id: "c1", name: "Maria Teste", phone: "5511999990000", city: null, state: null }],
      }))
    );
    render(<NewOrderButton />);
    fireEvent.click(screen.getByRole("button", { name: /novo pedido/i }));
    // escolhe a cliente: a tela vai sozinha para as peças
    fireEvent.change(await screen.findByPlaceholderText(/Nome, telefone ou CPF/), { target: { value: "Maria" } });
    fireEvent.click(await screen.findByText("Maria Teste", undefined, { timeout: 3000 }));
    fireEvent.click(await screen.findByText("Top Kesia"));
    fireEvent.change(await screen.findByLabelText("Quantidade Preto Único"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Quantidade Preto Plus"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /^Adicionar$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Conferir$/ }));

    const plus = (await screen.findByLabelText("Preço de Top Kesia Preto Plus")) as HTMLInputElement;
    const unico = screen.getByLabelText("Preço de Top Kesia Preto Único") as HTMLInputElement;
    expect(unico.value).toBe("50,00");
    expect(plus.value).toBe("60,00");

    // "50" a caminho de "500": os dois ficam iguais e o campo CONTINUA lá
    fireEvent.change(plus, { target: { value: "50" } });
    await waitFor(() => expect(screen.getByLabelText("Preço de Top Kesia Preto Plus")).toBeTruthy());
    expect(screen.queryByLabelText("Preço de Top Kesia")).toBeNull();
    expect((screen.getByLabelText("Preço de Top Kesia Preto Único") as HTMLInputElement).value).toBe("50,00");
  });
});
