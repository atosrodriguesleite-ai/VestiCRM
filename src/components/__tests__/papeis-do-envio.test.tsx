// @vitest-environment jsdom
// Guarda RN-115
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PapeisDoEnvio } from "@/app/(app)/separacao/papeis-do-envio";

/**
 * OS PAPÉIS DO ENVIO NA LINHA DA SEPARAÇÃO (RN-115): imprimir a etiqueta que
 * já foi comprada sem abrir o pedido — e NUNCA comprar por aqui.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("pedido sem etiqueta", () => {
  it("não oferece imprimir; quem pode comprar ganha só o atalho para o pedido", () => {
    render(<PapeisDoEnvio orderId="p1" papeis={null} atalhoDeCompra />);
    expect(screen.queryByText("Imprimir etiqueta")).toBeNull();
    const atalho = screen.getByText("Cotar e comprar etiqueta").closest("a")!;
    expect(atalho.getAttribute("href")).toBe("/pedidos/p1#envio");
  });

  it("quem não pode comprar não vê nada", () => {
    const { container } = render(<PapeisDoEnvio orderId="p1" papeis={null} atalhoDeCompra={false} />);
    expect(container.textContent).toBe("");
  });
});

describe("pedido com etiqueta comprada", () => {
  it("imprimir pede um link NOVO à porta do pedido e abre em outra aba", async () => {
    const pedir = vi.fn(async () => new Response(JSON.stringify({ url: "https://melhorenvio.example/etiqueta" }), { status: 200 }));
    const abrir = vi.fn();
    vi.stubGlobal("fetch", pedir);
    vi.stubGlobal("open", abrir);
    render(<PapeisDoEnvio orderId="p1" papeis={{ rastreio: "AB123456789BR", chaveDaNota: null, contribuinte: false }} atalhoDeCompra />);
    fireEvent.click(screen.getByText("Imprimir etiqueta"));
    await waitFor(() => expect(abrir).toHaveBeenCalled());
    const [url, opcoes] = pedir.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/orders/p1/frete");
    expect(JSON.parse(String(opcoes.body))).toEqual({ action: "etiqueta" });
    expect(abrir.mock.calls[0][0]).toBe("https://melhorenvio.example/etiqueta");
    // o link fica na linha: a janela aberta depois da resposta pode ser barrada como pop-up
    const reserva = (await screen.findByText("Não abriu? Toque aqui")).closest("a")!;
    expect(reserva.getAttribute("href")).toBe("https://melhorenvio.example/etiqueta");
    // com etiqueta não há atalho de compra
    expect(screen.queryByText("Cotar e comprar etiqueta")).toBeNull();
  });

  it("a recusa aparece em português e nada é aberto", async () => {
    const abrir = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Não foi possível gerar o link da etiqueta agora." }), { status: 502 })));
    vi.stubGlobal("open", abrir);
    render(<PapeisDoEnvio orderId="p1" papeis={{ rastreio: null, chaveDaNota: null, contribuinte: false }} atalhoDeCompra={false} />);
    fireEvent.click(screen.getByText("Imprimir etiqueta"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Não foi possível gerar o link"));
    expect(abrir).not.toHaveBeenCalled();
    expect(screen.getByText("rastreio ainda não saiu")).toBeTruthy();
  });

  it("sem nota o papel é a declaração de conteúdo; com nota, o DANFE", () => {
    render(<PapeisDoEnvio orderId="p1" papeis={{ rastreio: "X1", chaveDaNota: null, contribuinte: false }} atalhoDeCompra={false} />);
    expect(screen.getByText("Declaração de conteúdo").closest("a")!.getAttribute("href")).toBe("/declaracao/p1");
    expect(screen.queryByText("DANFE da nota")).toBeNull();
    cleanup();
    render(<PapeisDoEnvio orderId="p1" papeis={{ rastreio: "X1", chaveDaNota: "3".repeat(44), contribuinte: false }} atalhoDeCompra={false} />);
    expect(screen.queryByText("Declaração de conteúdo")).toBeNull();
    fireEvent.click(screen.getByText("DANFE da nota"));
    // os dois botões do DANFE levam a chave com que a ETIQUETA foi comprada (RN-111)
    const etiqueta = screen.getByText("DANFE em etiqueta 10 × 15 cm").closest("a")!;
    expect(etiqueta.getAttribute("href")).toContain(`chave=${"3".repeat(44)}`);
  });

  it("\"Copiado!\" só aparece quando copiou de verdade", async () => {
    // sem área de transferência e sem o comando antigo: copiarTexto devolve false
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    document.execCommand = vi.fn(() => false);
    render(<PapeisDoEnvio orderId="p1" papeis={{ rastreio: "AB123456789BR", chaveDaNota: null, contribuinte: false }} atalhoDeCompra={false} />);
    fireEvent.click(screen.getByText("AB123456789BR"));
    expect((await screen.findByRole("alert")).textContent).toContain("AB123456789BR");
    expect(screen.queryByText("Copiado!")).toBeNull();
  });
});
