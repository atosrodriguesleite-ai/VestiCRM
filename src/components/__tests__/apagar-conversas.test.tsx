// @vitest-environment jsdom
// Guarda RN-114
/**
 * A JANELA de apagar as conversas de uma loja: mostra o que vai embora, só
 * libera com o nome digitado, manda o MESMO corte em toda etapa (com a marca
 * de início só até o servidor aceitar a primeira) e diz o que ficou.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApagarConversas } from "@/app/(app)/gestao/apagar-conversas";

const CORTE = "2026-12-04T15:00:00.000Z";
type Etapa = { status?: number; apagadas?: number; restam?: number; poupadas?: number; error?: string };
let etapas: Etapa[] = [];
let corpos: { corte: string; inicio: boolean; confirmacao: string; companyId: string }[] = [];
let conectada = false;

beforeEach(() => {
  etapas = [];
  corpos = [];
  conectada = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) {
        return { ok: true, json: async () => ({ conversas: 250, mensagens: 501, corte: CORTE, conectada }) };
      }
      corpos.push(JSON.parse(String(init.body)));
      const e = etapas.shift() ?? { apagadas: 0, restam: 0 };
      const ok = (e.status ?? 200) === 200;
      return { ok, json: async () => (ok ? { ok: true, poupadas: 0, ...e } : { error: e.error }) };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const abrir = () => render(<ApagarConversas loja={{ id: "lojaA", nome: "Entre Linhas" }} aoFechar={() => {}} />);
const botao = () => screen.getByRole("button", { name: /apagar definitivamente|continuar apagando/i });
const digitar = (texto: string) =>
  fireEvent.change(screen.getByPlaceholderText("Digite o nome da loja"), { target: { value: texto } });

describe("janela de apagar conversas", () => {
  it("mostra quantas vão embora e só libera com o nome exato", async () => {
    abrir();
    await screen.findByText("250");
    expect(screen.getByText("501")).toBeTruthy();
    expect((botao() as HTMLButtonElement).disabled).toBe(true);
    digitar("Entre Linha");
    expect((botao() as HTMLButtonElement).disabled).toBe(true);
    digitar("entre linhas");
    expect((botao() as HTMLButtonElement).disabled).toBe(false);
    expect(corpos).toHaveLength(0);
  });

  it("repete as etapas com o MESMO corte da confirmação; a marca de início só na primeira", async () => {
    etapas = [
      { apagadas: 100, restam: 150 },
      { apagadas: 100, restam: 50 },
      { apagadas: 50, restam: 0, poupadas: 1 },
    ];
    abrir();
    await screen.findByText("250");
    digitar("Entre Linhas");
    fireEvent.click(botao());
    await screen.findByText(/A Central desta loja começa do zero/);
    expect(corpos.map((c) => c.corte)).toEqual([CORTE, CORTE, CORTE]);
    expect(corpos.map((c) => c.inicio)).toEqual([true, false, false]);
    expect(corpos.every((c) => c.companyId === "lojaA" && c.confirmacao === "Entre Linhas")).toBe(true);
    // o total é a soma do que o servidor disse, e a poupada é dita
    expect(screen.getByText("250")).toBeTruthy();
    expect(screen.getByText(/conversa ficou/)).toBeTruthy();
  });

  it("etapa que falha para, diz, e a retomada segue com o mesmo corte", async () => {
    etapas = [{ apagadas: 100, restam: 150 }, { status: 500, error: "A limpeza parou." }, { apagadas: 150, restam: 0 }];
    abrir();
    await screen.findByText("250");
    digitar("Entre Linhas");
    fireEvent.click(botao());
    await screen.findByText("A limpeza parou.");
    expect(screen.getByText(/Parou em/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /continuar apagando/i }));
    await screen.findByText(/A Central desta loja começa do zero/);
    expect(corpos.map((c) => c.corte)).toEqual([CORTE, CORTE, CORTE]);
    expect(corpos.map((c) => c.inicio)).toEqual([true, false, false]);
  });

  it("primeira etapa que falha: a retomada ainda é o início (a auditoria não se perde)", async () => {
    etapas = [{ status: 500, error: "Não foi possível registrar a limpeza." }, { apagadas: 250, restam: 0 }];
    abrir();
    await screen.findByText("250");
    digitar("Entre Linhas");
    fireEvent.click(botao());
    await screen.findByText("Não foi possível registrar a limpeza.");
    fireEvent.click(botao());
    await waitFor(() => expect(corpos).toHaveLength(2));
    expect(corpos.map((c) => c.inicio)).toEqual([true, true]);
    expect(corpos.map((c) => c.corte)).toEqual([CORTE, CORTE]);
  });

  it("loja conectada: avisa antes do clique", async () => {
    conectada = true;
    abrir();
    await screen.findByText(/Esta loja está com o WhatsApp conectado/);
  });
});
