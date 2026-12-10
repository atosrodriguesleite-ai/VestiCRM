// @vitest-environment jsdom
// Guarda RN-115
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanoDeEnvio, type Plano } from "@/app/(app)/separacao/plano-de-envio";

/**
 * O PLANO DE ENVIO NA LINHA DA SEPARAÇÃO (RN-115) — o comportamento: o que
 * a linha diz (sem plano, no prazo, hoje, atrasado), o que o salvar manda e
 * o que acontece quando a porta recusa.
 */
const AGORA = "2026-12-10T18:00:00.000Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function montar(plano: Plano, etiqueta: string | null = null) {
  const aoGravar = vi.fn();
  render(<PlanoDeEnvio orderId="p1" numero="#0486" plano={plano} etiqueta={etiqueta} agora={AGORA} aoGravar={aoGravar} />);
  return aoGravar;
}

describe("o que a linha diz", () => {
  it("sem plano, convida a definir os dois", () => {
    montar({ previsao: null, transportadora: null });
    expect(screen.getByText("Definir previsão de envio")).toBeTruthy();
    expect(screen.getByText("Definir transportadora")).toBeTruthy();
  });

  it("no prazo, hoje e atrasado dizem coisas diferentes", () => {
    montar({ previsao: "2026-12-12", transportadora: "Jadlog" });
    expect(screen.getByText("Sai em 12/12")).toBeTruthy();
    expect(screen.getByText("Jadlog")).toBeTruthy();
    cleanup();
    montar({ previsao: "2026-12-10", transportadora: null });
    expect(screen.getByText("Sai hoje")).toBeTruthy();
    cleanup();
    montar({ previsao: "2026-12-08", transportadora: null });
    expect(screen.getByText(/Era para sair em 08\/12 — atrasado/)).toBeTruthy();
  });

  it("etiqueta já comprada aparece no lugar da transportadora planejada", () => {
    montar({ previsao: null, transportadora: "Jadlog" }, "Correios SEDEX");
    expect(screen.getByText(/Correios SEDEX · etiqueta comprada/)).toBeTruthy();
    expect(screen.queryByText("Jadlog")).toBeNull();
  });
});

describe("salvar", () => {
  it("manda os dois campos para a porta do pedido e devolve o que o SERVIDOR gravou", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, previsao: "2026-12-12", transportadora: "Jadlog" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const aoGravar = montar({ previsao: null, transportadora: null });
    fireEvent.click(screen.getByText("Definir previsão de envio"));
    fireEvent.change(screen.getByLabelText(/Previsão de envio do #0486/), { target: { value: "2026-12-12" } });
    fireEvent.change(screen.getByLabelText("Transportadora"), { target: { value: "  Jadlog " } });
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(aoGravar).toHaveBeenCalledWith({ previsao: "2026-12-12", transportadora: "Jadlog" }));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/etiquetas/separacao/p1/envio");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ previsao: "2026-12-12", transportadora: "Jadlog" });
    // fechou o editor
    expect(screen.queryByText("Salvar")).toBeNull();
  });

  it("campo apagado viaja como null (tira a informação)", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, previsao: null, transportadora: null }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const aoGravar = montar({ previsao: "2026-12-12", transportadora: "Jadlog" });
    fireEvent.click(screen.getByText("Jadlog"));
    fireEvent.change(screen.getByLabelText(/Previsão de envio/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Transportadora"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(aoGravar).toHaveBeenCalled());
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ previsao: null, transportadora: null });
  });

  it("só o que MUDOU viaja: trocar a transportadora de um pedido com a previsão vencida não reenvia a data", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, previsao: "2026-12-08", transportadora: "Jadlog" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const aoGravar = montar({ previsao: "2026-12-08", transportadora: null });
    fireEvent.click(screen.getByText("Definir transportadora"));
    fireEvent.change(screen.getByLabelText("Transportadora"), { target: { value: "Jadlog" } });
    // o formulário não usa a validação do navegador (a data vencida é menor que o `min`)
    expect((screen.getByText("Salvar").closest("form") as HTMLFormElement).noValidate).toBe(true);
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(aoGravar).toHaveBeenCalledWith({ previsao: "2026-12-08", transportadora: "Jadlog" }));
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ transportadora: "Jadlog" });
  });

  it("salvar sem mudar nada só fecha — não vai ao servidor", () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const aoGravar = montar({ previsao: "2026-12-12", transportadora: "Jadlog" });
    fireEvent.click(screen.getByText("Jadlog"));
    fireEvent.click(screen.getByText("Salvar"));
    expect(f).not.toHaveBeenCalled();
    expect(aoGravar).not.toHaveBeenCalled();
    expect(screen.queryByText("Salvar")).toBeNull();
  });

  it("recusa da porta aparece na linha, o editor fica aberto e nada é dado como salvo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Este pedido não está mais na loja." }), { status: 409 })));
    const aoGravar = montar({ previsao: null, transportadora: null });
    fireEvent.click(screen.getByText("Definir transportadora"));
    fireEvent.change(screen.getByLabelText("Transportadora"), { target: { value: "Jadlog" } });
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("não está mais na loja"));
    expect(aoGravar).not.toHaveBeenCalled();
    expect(screen.getByText("Salvar")).toBeTruthy();
  });

  it("sessão vencida fala português (RN-064) e falha de rede não finge que salvou", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Não autenticado", sessao: "vencida" }), { status: 401 })));
    const aoGravar = montar({ previsao: null, transportadora: null });
    fireEvent.click(screen.getByText("Definir transportadora"));
    fireEvent.change(screen.getByLabelText("Transportadora"), { target: { value: "Jadlog" } });
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("OUTRA aba"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    fireEvent.click(screen.getByText("Salvar"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Sem conexão"));
    expect(aoGravar).not.toHaveBeenCalled();
  });
});
