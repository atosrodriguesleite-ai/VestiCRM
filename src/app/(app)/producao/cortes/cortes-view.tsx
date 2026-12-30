"use client";

/**
 * Cortes — coração do módulo Produção.
 * Fluxo: criar corte (reserva o peso no rolo, calcula enfesto ao vivo) →
 * registrar produção (parcial vira PROJEÇÃO do motor) → fechar (previsto ×
 * real × erro) → custos por peça. Ocorrências viram sobras reaproveitáveis.
 * Pensado pra celular: quem registra está do lado da mesa de corte.
 */

import { useEffect, useMemo, useState } from "react";
import { Portal } from "@/components/portal";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Card, EmptyState } from "@/components/ui";
import { extrasTemFaccao } from "@/lib/producao-faccao";
import {
  TETO_DE_ROLOS,
  deOndeSai,
  kgBR,
  kgComSobra,
  kgDosRolos,
  rolosDoCorte,
  tecidosComSaldo,
} from "@/lib/producao/tecido-do-corte";
import { folhasEmTexto, gradeDoEnfesto, riscoEmTexto } from "@/lib/producao/enfesto-do-corte";

export type ProdSettings = {
  tables: { name: string; lengthM: number }[];
  operators: string[];
  occurrenceTypes: string[];
  costItems: { name: string; value: number }[];
};

export type RollOption = {
  id: string;
  fabricId: string;
  /** quando o rolo chegou (ISO): o mais antigo sai primeiro */
  arrivedAt: string;
  /** lote/nota do rolo, para dizer de onde o corte sai */
  lotCode?: string | null;
  /** peso com que o rolo chegou: menos que isso em saldo = já começado */
  weightKg?: number;
  fabricName: string;
  color: string;
  remainingKg: number;
  yieldMPerKg: number;
  widthM: number;
  pricePerKg: number;
};

export type ScrapOption = {
  id: string;
  fabricName: string;
  color: string | null;
  weightKg: number;
  estimatedM: number | null;
  value: number;
  geometry: string | null;
};

export type CorteRow = {
  id: string;
  code: number;
  status: string;
  date: string;
  operator: string | null;
  tableName: string | null;
  tableLengthM: number | null;
  plannedKg: number;
  usedKg: number;
  planName: string | null;
  productName: string | null;
  gradeInfo: string | null;
  lengthM: number | null;
  sheets: number | null;
  piecesFirst: number | null;
  predictedTotal: number | null;
  predictedMin: number | null;
  predictedMax: number | null;
  predictedBasis: number;
  piecesRest: number | null;
  piecesTotal: number | null;
  errorPieces: number | null;
  fabricCost: number;
  costItems: { name: string; value: number }[];
  costPerPiece: number | null;
  notes: string | null;
  fabricName: string;
  fabricColor: string;
  rolos: { fabricName: string; color: string; kg: number; pricePerKg: number }[];
  occurrences: { id: string; type: string; description: string | null; lostKg: number }[];
  sobras: number;
  items: { name: string; color: string | null; size: string | null; pieces: number; pieceWeightG: number | null; stage: string }[];
  piecesWeightKg: number | null;
  utilizationPct: number | null;
  wasteKg: number | null;
};

/**
 * Linha da calculadora: `rollId` é a chave do par TECIDO × COR (RN-123 — no
 * corte se escolhe o tecido e a cor; os rolos são repartidos por baixo).
 */
type LinhaRolo = { rollId: string; kg: string };
/** Linha do formulário: tecido, cor (a chave do par) e quantos kg vão pro corte. */
type LinhaTecido = {
  fabricId: string;
  chave: string;
  /** a quantidade digitada, na unidade escolhida */
  kg: string;
  /** folhas desta cor no enfesto (RN-124) */
  folhas: string;
  /** na mesa de corte se conta em rolos; kg segue valendo */
  unidade: "rolos" | "kg";
  /** RN-125: quilos PESADOS que sobraram dos rolos e voltam ao estoque */
  sobrou: string;
};
/** um modelo desenhado no risco: nome, tamanho e quantas vezes aparece */
type LinhaDoRisco = { nome: string; tamanho: string; vezes: string };
/** o que a calculadora e o enfesto precisam saber de um par tecido × cor */
type ParTecidoCor = Pick<RollOption, "id" | "fabricName" | "color" | "remainingKg" | "yieldMPerKg" | "widthM">;

/** Linha do formulário: um modelo/SKU produzido, com peso unitário opcional. */
type LinhaModelo = { name: string; color: string; size: string; pieces: string; pieceWeightG: string };

const linhasParaItems = (linhas: LinhaModelo[]) =>
  linhas
    .filter((l) => l.name.trim() && parseInt(l.pieces, 10) >= 0)
    .map((l) => ({
      name: l.name.trim(),
      color: l.color.trim() || null,
      size: l.size.trim() || null,
      pieces: parseInt(l.pieces, 10) || 0,
      pieceWeightG: parseFloat(l.pieceWeightG.replace(",", ".")) > 0
        ? parseFloat(l.pieceWeightG.replace(",", "."))
        : null,
    }));

/** Totais ao vivo do método da balança (espelha resumoPesagem do servidor). */
function pesagemAoVivo(linhas: LinhaModelo[], kg: number) {
  const items = linhasParaItems(linhas);
  if (!(kg > 0) || items.length === 0) return null;
  if (items.some((i) => !i.pieceWeightG)) return null;
  const pesoPecas = items.reduce((a, i) => a + (i.pieces * i.pieceWeightG!) / 1000, 0);
  return {
    pesoPecas: Math.round(pesoPecas * 100) / 100,
    pct: Math.round((pesoPecas / kg) * 1000) / 10,
    lixo: Math.round(Math.max(0, kg - pesoPecas) * 100) / 100,
  };
}

const fmtCode = (n: number) => `#${String(n).padStart(6, "0")}`;
const fmtKg = (n: number) => `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`;
const fmtM = (n: number) => `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} m`;
const fmtR$ = (n: number) =>
  `R$ ${n.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  ABERTO: { label: "Na mesa", cls: "bg-amber-50 border-amber-200 text-amber-700" },
  PARCIAL: { label: "Parcial · projeção", cls: "bg-sky-50 border-sky-200 text-sky-700" },
  FECHADO: { label: "Fechado", cls: "bg-emerald-50 border-emerald-200 text-emerald-700" },
};

const inputCls =
  "w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-200";

export function CortesView({
  cortes,
  rolls,
  sobras,
  faccaoMedia,
  settings,
}: {
  cortes: CorteRow[];
  rolls: RollOption[];
  sobras: ScrapOption[];
  faccaoMedia: number | null;
  settings: ProdSettings;
}) {
  const [novo, setNovo] = useState(false);
  const [aberto, setAberto] = useState<CorteRow | null>(null);

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button
          onClick={() => setNovo(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-2.5 transition"
        >
          <Plus className="size-4" />
          Novo corte
        </button>
      </div>

      {cortes.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Scissors />}
            title="Nenhum corte registrado"
            hint="Cadastre um tecido e um rolo em Configurações e crie o primeiro corte."
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {cortes.map((c) => {
            const badge = STATUS_BADGE[c.status] ?? STATUS_BADGE.ABERTO;
            return (
              <button
                key={c.id}
                onClick={() => setAberto(c)}
                className="w-full text-left bg-white rounded-2xl border border-gray-100 hover:border-brand-200 shadow-sm p-4 transition"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono font-bold text-sm text-gray-800">
                      {fmtCode(c.code)}
                    </span>
                    <span
                      className={`rounded-full border text-[11px] font-semibold px-2.5 py-0.5 ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <span className="text-xs text-gray-400">
                    {new Date(c.date).toLocaleDateString("pt-BR")}
                  </span>
                </div>
                <p className="text-sm text-gray-700 mt-1.5 truncate">
                  <b>{c.fabricName}</b> · {c.fabricColor}
                  {c.productName && <> → {c.productName}</>}
                </p>
                <div className="flex items-center gap-3 flex-wrap text-xs text-gray-500 mt-1">
                  <span>{fmtKg(c.plannedKg)} destinados</span>
                  {c.lengthM != null && <span>{fmtM(c.lengthM)}</span>}
                  {c.sheets != null && c.sheets > 0 && <span>{c.sheets} folhas</span>}
                  {c.status === "PARCIAL" && c.predictedTotal != null && (
                    <span className="text-sky-700 font-semibold">
                      ✨ projeção: {Math.round(c.predictedTotal)} peças
                    </span>
                  )}
                  {c.status === "FECHADO" && c.piecesTotal != null && (
                    <span className="text-emerald-700 font-semibold">
                      {c.piecesTotal} peças
                      {c.costPerPiece != null && ` · ${fmtR$(c.costPerPiece)}/peça`}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {novo && (
        <NovoCorteModal
          rolls={rolls}
          sobras={sobras}
          settings={settings}
          modelosConhecidos={[...new Set(cortes.flatMap((c) => c.items.map((i) => i.name.trim())))].filter(Boolean).slice(0, 80)}
          onClose={() => setNovo(false)}
        />
      )}
      {aberto && (
        <CorteModal corte={aberto} settings={settings} faccaoMedia={faccaoMedia} onClose={() => setAberto(null)} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------- novo corte */

function NovoCorteModal({
  rolls,
  sobras,
  settings,
  modelosConhecidos,
  onClose,
}: {
  rolls: RollOption[];
  sobras: ScrapOption[];
  settings: ProdSettings;
  /** nomes de modelo já usados em cortes, para sugerir ao digitar */
  modelosConhecidos: string[];
  onClose: () => void;
}) {
  const [sobrasSel, setSobrasSel] = useState<string[]>([]);
  const router = useRouter();
  // RN-123: escolhe-se o TECIDO e a COR; o peso de cada rolo não identifica nada
  const tecidos = useMemo(() => tecidosComSaldo(rolls), [rolls]);
  const pares = useMemo<ParTecidoCor[]>(
    () =>
      tecidos.flatMap((t) =>
        t.cores.map((c) => ({
          id: c.chave,
          fabricName: t.fabricName,
          color: c.color,
          remainingKg: c.remainingKg,
          yieldMPerKg: t.yieldMPerKg,
          widthM: t.widthM,
        }))
      ),
    [tecidos]
  );
  const linhaNova = (fabricId?: string, usadas: string[] = []): LinhaTecido => {
    const t = tecidos.find((x) => x.fabricId === fabricId) ?? tecidos[0];
    // a próxima cor que ainda não está no corte (empilhar a mesma cor duas vezes é raro)
    const cor = t?.cores.find((c) => !usadas.includes(c.chave)) ?? t?.cores[0];
    return { fabricId: t?.fabricId ?? "", chave: cor?.chave ?? "", kg: "", folhas: "", unidade: "rolos", sobrou: "" };
  };
  const [linhasTecido, setLinhasTecido] = useState<LinhaTecido[]>(() => [linhaNova()]);
  const mudarLinha = (i: number, muda: Partial<LinhaTecido>) =>
    setLinhasTecido((ls) => ls.map((x, k) => (k === i ? { ...x, ...muda } : x)));
  // RN-124: o risco — os modelos que estão desenhados por cima do enfesto
  const [modelos, setModelos] = useState<LinhaDoRisco[]>([{ nome: "", tamanho: "", vezes: "1" }]);
  const mudarModelo = (i: number, muda: Partial<LinhaDoRisco>) =>
    setModelos((ms) => ms.map((x, k) => (k === i ? { ...x, ...muda } : x)));
  const [mesa, setMesa] = useState(settings.tables[0]?.name ?? "");
  const [mesaM, setMesaM] = useState(
    settings.tables[0] ? String(settings.tables[0].lengthM) : ""
  );
  const [operador, setOperador] = useState(settings.operators[0] ?? "");
  const [plano, setPlano] = useState("");
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [calc, setCalc] = useState(false); // calculadora de kg aberta
  /** o corte nasceu mas as peças não entraram: não deixa criar de novo */
  const [criadoSemPecas, setCriadoSemPecas] = useState(false);
  /**
   * Registrar com peças FECHA o corte, e corte fechado não se apaga: antes de
   * mandar, a janela mostra o resumo e pede a confirmação (achado da revisão).
   */
  const [conferindo, setConferindo] = useState(false);
  // mexeu em qualquer número: a conferência recomeça
  useEffect(() => setConferindo(false), [linhasTecido, modelos, sobrasSel]);

  const num = (v: string) => parseFloat(v.replace(",", "."));
  const mesaNum = num(mesaM);
  // cada linha: a cor do estoque, os quilos (digitados, ou os dos rolos) e as folhas
  const linhas = linhasTecido.map((l) => {
    const t = tecidos.find((x) => x.fabricId === l.fabricId);
    const cor = t?.cores.find((c) => c.chave === l.chave);
    const qtd = num(l.kg);
    // em rolos: o que os rolos têm, menos a sobra pesada (RN-125)
    const dosRolos = cor && qtd > 0 && l.unidade === "rolos" ? (kgDosRolos(cor, qtd) ?? NaN) : NaN;
    const sobrou = l.unidade === "rolos" && l.sobrou.trim() ? num(l.sobrou) : 0;
    const kg =
      !cor || !(qtd > 0) ? NaN : l.unidade === "rolos" ? (dosRolos > 0 ? (kgComSobra(dosRolos, sobrou) ?? NaN) : NaN) : qtd;
    return { l, t, cor, qtd, kg, dosRolos, sobrou, folhas: parseInt(l.folhas, 10) || 0, par: pares.find((p) => p.id === l.chave) };
  });
  const rolosValidos = linhas
    .map((x) => ({ roll: x.par, kg: x.kg }))
    .filter((x): x is { roll: ParTecidoCor; kg: number } => Boolean(x.roll) && x.kg > 0);
  const sobrasEscolhidas = sobras.filter((x) => sobrasSel.includes(x.id));
  const kgTotal =
    rolosValidos.reduce((a, x) => a + x.kg, 0) +
    sobrasEscolhidas.reduce((a, x) => a + x.weightKg, 0);
  const metros =
    rolosValidos.reduce((a, x) => a + x.kg * x.roll.yieldMPerKg, 0) +
    sobrasEscolhidas.reduce((a, x) => a + (x.estimatedM ?? 0), 0);
  const folhasPelaMesa = metros > 0 && mesaNum > 0 ? Math.floor(metros / mesaNum) : 0;

  // a grade do enfesto: folhas de cada cor × vezes de cada modelo no risco
  const grade = gradeDoEnfesto(
    linhas.filter((x) => x.cor).map((x) => ({ color: x.cor!.color, folhas: x.folhas })),
    modelos.map((m) => ({ name: m.nome, size: m.tamanho, vezes: parseInt(m.vezes, 10) || 0 }))
  );
  const temRisco = grade.modelos.length > 0;

  /** o que falta para registrar — dito antes de mandar qualquer coisa */
  function faltando(): string | null {
    // a mesma cor do mesmo tecido em duas linhas: em rolos, cada linha
    // contaria a partir do PRIMEIRO rolo e o corte baixaria tecido a menos
    // (achado da revisão) — junta-se numa linha só
    const vistas = new Set<string>();
    for (const x of linhas) {
      if (!x.cor || !(x.qtd > 0 || x.folhas > 0)) continue;
      if (vistas.has(x.cor.chave))
        return `${x.t?.fabricName ?? ""} — ${x.cor.color} aparece em duas linhas. Junte numa só, somando as folhas e o tecido.`;
      vistas.add(x.cor.chave);
    }
    for (const x of linhas) {
      if (!x.cor) continue;
      const nome = `${x.t?.fabricName ?? ""} — ${x.cor.color}`;
      if (x.dosRolos > 0 && !(x.kg > 0))
        return `${nome}: a sobra tem que ser menor que os ${kgBR(x.dosRolos)} kg que saíram dos rolos. Confira o peso (use vírgula: 3,2).`;
      if (x.qtd > 0 && x.l.unidade === "rolos" && !(x.kg > 0))
        return `${nome}: há ${x.cor.rolos.length} ${x.cor.rolos.length === 1 ? "rolo" : "rolos"} em estoque e o corte pede ${x.l.kg}.`;
      if (temRisco && x.folhas > 0 && !(x.kg > 0)) return `${nome}: diga quanto tecido foi usado (rolos ou kg).`;
      if (temRisco && x.kg > 0 && x.folhas === 0) return `${nome}: diga quantas folhas desta cor foram empilhadas.`;
    }
    if (temRisco && grade.folhas === 0) return "Diga quantas folhas de cada cor foram empilhadas.";
    if (grade.itens.length > 400)
      return `Este corte daria ${grade.itens.length} linhas de modelo × cor, e o limite é 400. Divida em dois cortes.`;
    return null;
  }

  async function salvar() {
    if (rolosValidos.length === 0 && sobrasEscolhidas.length === 0) return;
    const falta = faltando();
    if (falta) {
      setErro(falta);
      return;
    }
    // os quilos de cada cor são repartidos nos rolos dela (o já começado
    // primeiro, depois o mais antigo) — a porta do corte segue recebendo rolo a rolo
    const repartido = rolosDoCorte(
      tecidos,
      linhas.map((x) => ({ fabricId: x.l.fabricId, color: x.cor?.color ?? "", kg: x.kg }))
    );
    if (!repartido.ok) {
      setErro(repartido.frase);
      return;
    }
    if (repartido.rolos.length > TETO_DE_ROLOS) {
      setErro(
        `Este corte passaria por ${repartido.rolos.length} rolos, e o limite é ${TETO_DE_ROLOS}. Divida em dois cortes.`
      );
      return;
    }
    // com peças o corte FECHA: primeiro toque confere, o segundo registra
    if (grade.pecas > 0 && !conferindo) {
      setErro("");
      setConferindo(true);
      return;
    }
    setSalvando(true);
    setErro("");
    const nomes = [...new Set(grade.modelos.map((m) => m.name))].join(" + ");
    const folhasDitas = folhasEmTexto(grade);
    // RN-125: a sobra pesada fica escrita no corte (o rolo só mostra o saldo)
    const sobrasDitas = linhas
      .filter((x) => x.cor && x.kg > 0 && x.sobrou > 0)
      .map((x) => `${x.cor!.color} ${kgBR(x.sobrou)} kg`)
      .join(" · ");
    const res = await fetch("/api/producao/cortes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rolos: repartido.rolos,
        sobras: sobrasSel.map((id) => ({ scrapId: id })),
        tableName: mesa || null,
        tableLengthM: mesaNum > 0 ? mesaNum : null,
        operator: operador || null,
        productName: nomes ? nomes.slice(0, 120) : null,
        gradeInfo: temRisco ? riscoEmTexto(grade) : null,
        planName: plano || null,
        notes: [folhasDitas && `Folhas: ${folhasDitas}`, sobrasDitas && `Sobra pesada que voltou ao estoque: ${sobrasDitas}`, obs]
          .filter(Boolean)
          .join("\n")
          .slice(0, 1000) || null,
      }),
    });
    if (!res.ok) {
      setSalvando(false);
      const d = await res.json().catch(() => ({}));
      setErro(d.error ?? "Não foi possível criar o corte.");
      // faltou saldo: alguém cortou no meio. Os saldos da janela são os da
      // abertura da página — sem recarregar, a nova tentativa pediria do
      // mesmo rolo de novo (achado da revisão)
      if (res.status === 409) router.refresh();
      return;
    }
    const corte = (await res.json().catch(() => ({}))) as { id?: string; code?: number; plannedKg?: number };
    // RN-124: o corte é registrado DEPOIS de cortar — as peças já são
    // conhecidas (folhas × vezes) e entram na costura na mesma hora, pela
    // porta de sempre da produção do corte
    if (grade.pecas > 0 && corte.id) {
      const pecas = await fetch(`/api/producao/cortes/${corte.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "producao",
          usedKg: corte.plannedKg,
          items: grade.itens.map((i) => ({ name: i.name, size: i.size, color: i.color, pieces: i.pieces })),
          destinoSobra: "CORTAR_DEPOIS",
        }),
      }).catch(() => null);
      if (!pecas?.ok) {
        const d = pecas ? await pecas.json().catch(() => ({})) : {};
        setSalvando(false);
        setCriadoSemPecas(true);
        setErro(
          `O corte #${String(corte.code ?? "").padStart(6, "0")} foi criado e o tecido foi baixado, mas as peças NÃO foram registradas${d.error ? ` (${d.error})` : ""}. Feche esta janela, abra o corte na lista e registre a produção por lá — não crie o corte de novo.`
        );
        router.refresh();
        return;
      }
    }
    setSalvando(false);
    onClose();
    router.refresh();
  }

  return (
    <Modal titulo="Novo corte" onClose={onClose}>
      <div className="space-y-4">
        {/* 1 · o enfesto: as cores empilhadas */}
        <div>
          <p className="text-xs font-semibold text-gray-700">1 · Cores empilhadas no enfesto</p>
          <p className="text-[11px] text-gray-400 mb-1.5">
            Para cada cor: quantas folhas e quanto tecido saiu (em rolos ou em kg).
          </p>
          <div className="space-y-2.5">
            {linhas.map(({ l, t, cor, kg, qtd, dosRolos, sobrou }, i) => (
              <div key={i} className="rounded-xl border border-gray-100 p-2.5 space-y-1.5">
                <div className="grid grid-cols-[1fr_1fr_20px] gap-1.5 items-center">
                  <select
                    aria-label="Tecido"
                    value={l.fabricId}
                    onChange={(e) => {
                      const novo = tecidos.find((x) => x.fabricId === e.target.value);
                      mudarLinha(i, { fabricId: e.target.value, chave: novo?.cores[0]?.chave ?? "", kg: "", sobrou: "" });
                    }}
                    className={inputCls}
                  >
                    {tecidos.map((x) => (
                      <option key={x.fabricId} value={x.fabricId}>
                        {x.fabricName}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Cor"
                    value={l.chave}
                    onChange={(e) => mudarLinha(i, { chave: e.target.value, kg: "", sobrou: "" })}
                    className={inputCls}
                  >
                    {(t?.cores ?? []).map((c) => (
                      <option key={c.chave} value={c.chave}>
                        {c.color}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => setLinhasTecido(linhasTecido.filter((_, k) => k !== i))}
                    disabled={linhasTecido.length === 1}
                    className="text-gray-300 hover:text-rose-500 disabled:opacity-30"
                    title="Remover esta cor"
                  >
                    <X className="size-4 mx-auto" />
                  </button>
                </div>
                <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-1.5 items-center">
                  <label className="relative block">
                    <input
                      aria-label="Folhas"
                      value={l.folhas}
                      onChange={(e) => mudarLinha(i, { folhas: e.target.value.replace(/\D/g, "") })}
                      inputMode="numeric"
                      placeholder="0"
                      className={inputCls + " pr-14"}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-gray-400">folhas</span>
                  </label>
                  <input
                    aria-label="Quantidade"
                    value={l.kg}
                    onChange={(e) => mudarLinha(i, { kg: e.target.value })}
                    inputMode="decimal"
                    placeholder={l.unidade === "rolos" ? "quantos rolos" : "kg"}
                    className={inputCls}
                  />
                  <select
                    aria-label="Unidade"
                    value={l.unidade}
                    onChange={(e) => mudarLinha(i, { unidade: e.target.value as "rolos" | "kg", kg: "", sobrou: "" })}
                    className={inputCls + " !w-auto !px-2"}
                  >
                    <option value="rolos">rolos</option>
                    <option value="kg">kg</option>
                  </select>
                  <button
                    onClick={() => {
                      if (!cor) return;
                      // o número exato (até o grama): arredondar para cima pediria mais do que há
                      mudarLinha(i, {
                        kg: l.unidade === "rolos" ? String(cor.rolos.length) : String(cor.remainingKg).replace(".", ","),
                      });
                    }}
                    className="text-[11px] text-brand-600 font-medium underline underline-offset-2 whitespace-nowrap px-0.5"
                    title="Destinar a este corte tudo o que há desta cor"
                  >
                    tudo
                  </button>
                </div>
                {l.unidade === "rolos" && (
                  <label className="flex items-center gap-2 text-[11px] text-gray-500">
                    <span className="whitespace-nowrap">Sobrou tecido? Pese e diga:</span>
                    <span className="relative block w-28">
                      <input
                        aria-label="Sobrou (kg pesado)"
                        value={l.sobrou}
                        onChange={(e) => mudarLinha(i, { sobrou: e.target.value.replace(/[^\d.,]/g, "") })}
                        inputMode="decimal"
                        placeholder="0"
                        className={inputCls + " pr-8"}
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400">kg</span>
                    </span>
                  </label>
                )}
                {cor && (
                  <p className="text-[11px] text-gray-400">
                    Em estoque: {cor.rolos.length} {cor.rolos.length === 1 ? "rolo" : "rolos"}
                    {cor.comecados > 0 && ` (${cor.comecados} já começado${cor.comecados === 1 ? "" : "s"})`} ·{" "}
                    {kgBR(cor.remainingKg)} kg
                    {l.unidade === "rolos" && kg > 0 && (
                      <span className="text-gray-600">
                        {" "}
                        · este corte baixa {kgBR(kg)} kg
                        {sobrou > 0 && ` (${kgBR(dosRolos)} kg dos rolos − ${kgBR(sobrou)} kg que voltam ao estoque)`}
                      </span>
                    )}
                  </p>
                )}
                {cor && dosRolos > 0 && !(kg > 0) && (
                  <p className="text-[11px] text-rose-600">
                    A sobra tem que ser menor que os {kgBR(dosRolos)} kg que saíram dos rolos.
                  </p>
                )}
                {cor && l.unidade === "rolos" && qtd > 0 && !(dosRolos > 0) && (
                  <p className="text-[11px] text-rose-600">
                    Só há {cor.rolos.length} {cor.rolos.length === 1 ? "rolo" : "rolos"} desta cor.
                  </p>
                )}
                {cor && l.unidade === "kg" && deOndeSai(cor, qtd) && (
                  <p className="text-[11px] text-amber-700">{deOndeSai(cor, qtd)}</p>
                )}
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex items-center gap-3 flex-wrap">
            <button
              onClick={() =>
                setLinhasTecido([
                  ...linhasTecido,
                  linhaNova(
                    linhasTecido[linhasTecido.length - 1]?.fabricId,
                    linhasTecido.map((x) => x.chave)
                  ),
                ])
              }
              className="text-xs text-brand-600 font-medium underline underline-offset-2"
            >
              + outra cor neste corte
            </button>
            {rolls.length > 0 && (
              <button
                onClick={() => setCalc((v) => !v)}
                className="text-xs text-gray-500 hover:text-brand-600 font-medium underline underline-offset-2"
              >
                🧮 não sei os kg — calcular pelo risco
              </button>
            )}
          </div>

          {calc && rolls.length > 0 && (
            <CalculadoraKg
              linhas={linhasTecido.map((l) => ({ rollId: l.chave, kg: l.kg }))}
              rolls={pares}
              mesaM={mesaNum > 0 ? mesaNum : null}
              onAplicar={(kgPorLinha, planName) => {
                setLinhasTecido((ls) =>
                  ls.map((x, i) =>
                    kgPorLinha[i] != null
                      ? { ...x, unidade: "kg" as const, sobrou: "", kg: kgPorLinha[i]!.toFixed(2).replace(".", ",") }
                      : x
                  )
                );
                if (planName && !plano) setPlano(planName);
                setCalc(false);
              }}
              onFechar={() => setCalc(false)}
            />
          )}
          {rolls.length === 0 && (
            <p className="text-[11px] text-amber-700">
              Nenhum tecido com saldo — lance a nota ou cadastre em Configurações.
            </p>
          )}
          {sobras.length > 0 && (
            <div className="mt-2 rounded-xl border border-emerald-100 bg-emerald-50/40 p-2.5">
              <p className="text-[11px] font-semibold text-emerald-800 mb-1.5">
                ♻️ Reaproveitar sobra (entra inteira, custo herdado do rolo)
              </p>
              <div className="space-y-1 max-h-32 overflow-y-auto thin-scroll">
                {sobras.map((sb) => (
                  <label key={sb.id} className="flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      className="accent-emerald-600"
                      checked={sobrasSel.includes(sb.id)}
                      onChange={(e) =>
                        setSobrasSel(
                          e.target.checked
                            ? [...sobrasSel, sb.id]
                            : sobrasSel.filter((x) => x !== sb.id)
                        )
                      }
                    />
                    <span className="min-w-0 truncate">
                      {sb.fabricName}
                      {sb.color && ` · ${sb.color}`} — {sb.weightKg.toLocaleString("pt-BR")} kg
                      {sb.geometry && ` · ${sb.geometry.toLowerCase()}`}
                      <span className="text-emerald-600"> · R$ {sb.value.toFixed(2).replace(".", ",")}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 2 · o risco: os modelos cortados por cima */}
        <div>
          <p className="text-xs font-semibold text-gray-700">2 · Modelos do risco</p>
          <p className="text-[11px] text-gray-400 mb-1.5">
            O que está desenhado em cima do enfesto. Se o mesmo modelo aparece duas vezes no risco, ponha 2.
          </p>
          <div className="grid grid-cols-[1fr_64px_64px_20px] gap-1.5 text-[11px] text-gray-400 mb-0.5">
            <span>Modelo</span>
            <span className="text-center">Tamanho</span>
            <span className="text-center">Vezes</span>
            <span />
          </div>
          <div className="space-y-1.5">
            {modelos.map((m, i) => (
              <div key={i} className="grid grid-cols-[1fr_64px_64px_20px] gap-1.5 items-center">
                <input
                  aria-label="Modelo"
                  value={m.nome}
                  onChange={(e) => mudarModelo(i, { nome: e.target.value })}
                  list="modelos-do-risco"
                  placeholder="Baby Look"
                  maxLength={120}
                  className={inputCls}
                />
                <input
                  aria-label="Tamanho"
                  value={m.tamanho}
                  onChange={(e) => mudarModelo(i, { tamanho: e.target.value })}
                  placeholder="P"
                  maxLength={30}
                  className={inputCls + " !px-2 text-center"}
                />
                <label className="relative block">
                  <input
                    aria-label="Vezes no risco"
                    value={m.vezes}
                    onChange={(e) => mudarModelo(i, { vezes: e.target.value.replace(/\D/g, "") })}
                    inputMode="numeric"
                    className={inputCls + " !pl-2 !pr-5 text-center"}
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-gray-400">×</span>
                </label>
                <button
                  onClick={() => setModelos(modelos.filter((_, k) => k !== i))}
                  disabled={modelos.length === 1}
                  className="text-gray-300 hover:text-rose-500 disabled:opacity-30"
                  title="Remover este modelo"
                >
                  <X className="size-4 mx-auto" />
                </button>
              </div>
            ))}
          </div>
          <datalist id="modelos-do-risco">
            {modelosConhecidos.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <button
            onClick={() => {
              const ultimo = modelos[modelos.length - 1];
              // o modelo seguinte costuma ser o mesmo em outro tamanho
              setModelos([...modelos, { nome: ultimo?.nome ?? "", tamanho: "", vezes: "1" }]);
            }}
            className="mt-1.5 text-xs text-brand-600 font-medium underline underline-offset-2"
          >
            + outro modelo no risco
          </button>
        </div>

        {/* 3 · o que sai: folhas × vezes */}
        {grade.pecas > 0 && (
          <div className="rounded-xl bg-brand-50 border border-brand-100 p-3">
            <p className="text-xs font-semibold text-brand-800">
              3 · O que sai deste corte: {grade.pecas.toLocaleString("pt-BR")} peças
            </p>
            <p className="text-[11px] text-brand-700/80 mb-2">
              {grade.folhas} {grade.folhas === 1 ? "folha" : "folhas"} × {grade.pecasPorFolha}{" "}
              {grade.pecasPorFolha === 1 ? "peça" : "peças"} por folha. Vão direto para a costura.
            </p>
            <div className="overflow-x-auto thin-scroll">
              <table className="w-full text-xs tabular-nums" aria-label="Peças por modelo e cor">
                <thead>
                  <tr className="text-brand-700/70">
                    <th className="text-left font-medium pr-2 pb-1">Modelo</th>
                    {grade.cores.map((c) => (
                      <th key={c.color} className="text-right font-medium px-1.5 pb-1 whitespace-nowrap">
                        {c.color}
                      </th>
                    ))}
                    <th className="text-right font-semibold pl-2 pb-1">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {grade.modelos.map((m) => (
                    <tr key={`${m.name}|${m.size}`} className="border-t border-brand-100">
                      <td className="text-left pr-2 py-1 text-brand-900 whitespace-nowrap">
                        {m.name}
                        {m.size && <b> {m.size}</b>}
                        {m.vezes > 1 && <span className="text-brand-700/60"> ×{m.vezes}</span>}
                      </td>
                      {grade.cores.map((c) => (
                        <td key={c.color} className="text-right px-1.5 py-1 text-brand-900">
                          {c.folhas * m.vezes}
                        </td>
                      ))}
                      <td className="text-right pl-2 py-1 font-semibold text-brand-900">{m.pecas}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-brand-200 font-semibold text-brand-900">
                    <td className="text-left pr-2 pt-1">Total</td>
                    {grade.cores.map((c) => (
                      <td key={c.color} className="text-right px-1.5 pt-1">
                        {c.pecas}
                      </td>
                    ))}
                    <td className="text-right pl-2 pt-1">{grade.pecas}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="block text-xs font-medium text-gray-600">
            Operador
            <input
              value={operador}
              onChange={(e) => setOperador(e.target.value)}
              list="ops-list"
              placeholder="Quem corta"
              className={inputCls + " mt-1"}
            />
            <datalist id="ops-list">
              {settings.operators.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          </label>
          <label className="block text-xs font-medium text-gray-600">
            Mesa
            <input
              value={mesa}
              onChange={(e) => {
                setMesa(e.target.value);
                const t = settings.tables.find((x) => x.name === e.target.value);
                if (t) setMesaM(String(t.lengthM));
              }}
              list="mesas-list"
              placeholder="Mesa 1"
              className={inputCls + " mt-1"}
            />
            <datalist id="mesas-list">
              {settings.tables.map((t) => (
                <option key={t.name} value={t.name} />
              ))}
            </datalist>
          </label>
          <label className="block text-xs font-medium text-gray-600">
            Comprimento da mesa (m)
            <input
              value={mesaM}
              onChange={(e) => setMesaM(e.target.value)}
              inputMode="decimal"
              placeholder="5"
              className={inputCls + " mt-1"}
            />
          </label>
          <label className="block text-xs font-medium text-gray-600">
            Plano de corte
            <input
              value={plano}
              onChange={(e) => setPlano(e.target.value)}
              placeholder="opcional"
              className={inputCls + " mt-1"}
            />
          </label>
        </div>

        <label className="block text-xs font-medium text-gray-600">
          Observações
          <textarea
            value={obs}
            onChange={(e) => setObs(e.target.value)}
            rows={2}
            className={inputCls + " mt-1"}
          />
        </label>

        {kgTotal > 0 && (
          <div className="rounded-xl bg-gray-50 border border-gray-100 p-3 text-xs text-gray-600">
            Tecido deste corte: <b>{fmtKg(kgTotal)}</b> em {rolosValidos.length}{" "}
            {rolosValidos.length === 1 ? "cor" : "cores"} = <b>{fmtM(metros)}</b>
            {mesaNum > 0 && (
              <>
                {" "}→ na mesa de {mesaNum.toLocaleString("pt-BR")} m daria{" "}
                <b>
                  {folhasPelaMesa} folha{folhasPelaMesa === 1 ? "" : "s"}
                </b>
                {grade.folhas > 0 && ` (você informou ${grade.folhas})`}
              </>
            )}
          </div>
        )}
        {erro && <p role="alert" className="text-sm text-rose-600 bg-rose-50 rounded-lg px-3 py-2">{erro}</p>}

        {conferindo && grade.pecas > 0 && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
            <p className="font-semibold">Confira antes de registrar</p>
            <p>
              <b>{grade.pecas.toLocaleString("pt-BR")} peças</b> vão para a costura e{" "}
              <b>{fmtKg(kgTotal)}</b> de tecido saem do estoque:{" "}
              {linhas
                .filter((x) => x.cor && x.kg > 0)
                .map(
                  (x) =>
                    `${x.cor!.color} ${kgBR(x.kg)} kg${x.sobrou > 0 ? ` (sobra de ${kgBR(x.sobrou)} kg volta ao estoque)` : ""}`
                )
                .join(" · ")}
              .
            </p>
            <p>Depois de registrado o corte fica fechado e não dá para apagar. Está certo?</p>
            <button onClick={() => setConferindo(false)} className="underline font-medium">
              Voltar e corrigir
            </button>
          </div>
        )}

        <button
          onClick={salvar}
          disabled={salvando || criadoSemPecas || (rolosValidos.length === 0 && sobrasEscolhidas.length === 0)}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium px-4 py-3 transition disabled:opacity-50"
        >
          {salvando ? <Loader2 className="size-4 animate-spin" /> : <Scissors className="size-4" />}
          {grade.pecas > 0
            ? conferindo
              ? "Está certo, registrar"
              : `Registrar corte · ${grade.pecas.toLocaleString("pt-BR")} peças para a costura`
            : "Criar corte"}
        </button>
        {grade.pecas === 0 && (
          <p className="text-[11px] text-gray-400 text-center">
            Sem modelos e folhas, o corte fica aberto e as peças são registradas depois.
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------ calculadora de kg */

type PlanoResumo = { id: string; nome: string };
type RiscoResumo = {
  rotulo: string;
  comprimentoM: number;
  folhas: number;
  larguraM: number;
  pano: string;
};

/**
 * Calculadora de kg — resolve o "sei o risco, não sei o peso".
 *
 * A conta é o inverso do que o sistema já faz: metros = comprimento do
 * risco × folhas; kg = metros ÷ rendimento do tecido (m/kg). Cada cor tem
 * suas folhas (enfesto multicolor), e a margem cobre ponta, emenda e
 * variação do rendimento — sempre pra CIMA, que faltar pano no meio do
 * enfesto para a mesa.
 *
 * Se a loja tem o módulo Plano de Corte, dá pra puxar o risco pronto de um
 * plano salvo (comprimento e folhas vêm preenchidos).
 */
function CalculadoraKg({
  linhas,
  rolls,
  mesaM,
  onAplicar,
  onFechar,
}: {
  linhas: LinhaRolo[];
  rolls: ParTecidoCor[];
  mesaM: number | null;
  onAplicar: (kgPorLinha: (number | null)[], planName?: string) => void;
  onFechar: () => void;
}) {
  const [riscoM, setRiscoM] = useState("");
  const [margem, setMargem] = useState("5");
  const [folhas, setFolhas] = useState<Record<number, string>>({});
  const [planos, setPlanos] = useState<PlanoResumo[] | null>(null);
  const [planoId, setPlanoId] = useState("");
  const [riscos, setRiscos] = useState<RiscoResumo[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [planoNome, setPlanoNome] = useState("");

  // planos salvos (silencioso se o módulo Plano de Corte estiver desligado)
  useEffect(() => {
    let vivo = true;
    fetch("/api/plano-corte/gerar")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!vivo || !Array.isArray(d)) return;
        setPlanos(
          d
            .filter((p: { status: string }) => p.status !== "EM_ANDAMENTO")
            .slice(0, 15)
            .map((p: { id: string; nome: string | null; modelName: string | null }) => ({
              id: p.id,
              nome: p.nome || p.modelName || "Plano de corte",
            }))
        );
      })
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, []);

  async function abrirPlano(id: string) {
    setPlanoId(id);
    setRiscos([]);
    if (!id) return;
    setCarregando(true);
    try {
      const r = await fetch(`/api/plano-corte/planos/${id}`);
      if (!r.ok) return;
      const d = await r.json();
      setPlanoNome(d.nome || d.modelName || "");
      const lista: RiscoResumo[] = [];
      for (const plano of d.resultado?.planos ?? [])
        for (const risco of plano.riscos ?? [])
          lista.push({
            rotulo: risco.rotulo ?? "risco",
            comprimentoM: risco.comprimentoCm / 100,
            folhas: risco.folhas,
            larguraM: risco.larguraCm / 100,
            pano: plano.pano,
          });
      setRiscos(lista);
    } finally {
      setCarregando(false);
    }
  }

  const num = (v: string) => parseFloat(v.replace(",", ".")) || 0;
  const risco = num(riscoM);
  const fator = 1 + num(margem) / 100;

  // kg de cada linha: metros da cor ÷ rendimento do tecido daquele rolo
  const calculo = linhas.map((l, i) => {
    const roll = rolls.find((r) => r.id === l.rollId);
    const f = parseInt(folhas[i] ?? "", 10) || 0;
    if (!roll || risco <= 0 || f <= 0) return null;
    const metros = risco * f * fator;
    return {
      roll,
      folhas: f,
      metros,
      kg: roll.yieldMPerKg > 0 ? metros / roll.yieldMPerKg : 0,
    };
  });
  const algum = calculo.some((c) => c && c.kg > 0);
  const totalFolhas = calculo.reduce((a, c) => a + (c?.folhas ?? 0), 0);

  // avisos: risco maior que a mesa, saldo insuficiente, largura diferente
  const avisos: string[] = [];
  if (mesaM && risco > mesaM)
    avisos.push(
      `O risco (${risco.toLocaleString("pt-BR")} m) é maior que a mesa (${mesaM.toLocaleString("pt-BR")} m).`
    );
  for (const c of calculo) {
    if (!c) continue;
    if (c.kg > c.roll.remainingKg + 0.001)
      avisos.push(
        `${c.roll.color}: precisa de ${c.kg.toFixed(2).replace(".", ",")} kg e há ${c.roll.remainingKg.toFixed(2).replace(".", ",")} kg em estoque.`
      );
  }
  const larguraPlano = riscos[0]?.larguraM;
  const larguraDif = calculo.find(
    (c) => c && larguraPlano && Math.abs(c.roll.widthM - larguraPlano) > 0.03
  );
  if (larguraDif && larguraPlano)
    avisos.push(
      `O plano foi feito com tecido de ${larguraPlano.toLocaleString("pt-BR")} m e este tecido tem ${larguraDif.roll.widthM.toLocaleString("pt-BR")} m de largura.`
    );

  return (
    <div className="mt-2 rounded-xl border border-brand-200 bg-brand-50/40 p-3 space-y-2.5">
      <p className="text-xs font-semibold text-gray-700">
        🧮 Calcular os kg pelo risco
      </p>

      {planos && planos.length > 0 && (
        <div>
          <label className="block text-[11px] font-medium text-gray-500 mb-1">
            Puxar de um plano de corte salvo (opcional)
          </label>
          <select
            value={planoId}
            onChange={(e) => abrirPlano(e.target.value)}
            className={inputCls + " w-full"}
          >
            <option value="">— digitar na mão —</option>
            {planos.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </select>
          {carregando && (
            <p className="text-[11px] text-gray-400 mt-1">carregando riscos...</p>
          )}
          {riscos.length > 0 && (
            <div className="mt-1.5 space-y-1">
              {riscos.map((r, i) => (
                <button
                  key={i}
                  onClick={() => {
                    setRiscoM(r.comprimentoM.toFixed(2).replace(".", ","));
                    // folhas do plano vão pra primeira cor; o resto você divide
                    setFolhas({ 0: String(r.folhas) });
                  }}
                  className="w-full text-left rounded-lg border border-gray-200 bg-white hover:border-brand-300 px-2.5 py-1.5 text-[11px] text-gray-600 transition"
                >
                  <b className="text-gray-800">
                    {r.pano === "FOR" ? "Forro" : "Tecido"} ·{" "}
                    {r.comprimentoM.toFixed(2).replace(".", ",")} m × {r.folhas} folhas
                  </b>
                  <span className="block text-gray-400 truncate">{r.rotulo}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="block text-[11px] font-medium text-gray-500 mb-1">
            Comprimento do risco (m)
          </span>
          <input
            value={riscoM}
            onChange={(e) => setRiscoM(e.target.value)}
            inputMode="decimal"
            placeholder="4,28"
            className={inputCls + " w-full"}
          />
        </label>
        <label className="block">
          <span className="block text-[11px] font-medium text-gray-500 mb-1">
            Margem de segurança (%)
          </span>
          <input
            value={margem}
            onChange={(e) => setMargem(e.target.value)}
            inputMode="decimal"
            placeholder="5"
            className={inputCls + " w-full"}
          />
        </label>
      </div>

      <div>
        <p className="text-[11px] font-medium text-gray-500 mb-1">
          Folhas (camadas) de cada cor
        </p>
        <div className="space-y-1.5">
          {linhas.map((l, i) => {
            const roll = rolls.find((r) => r.id === l.rollId);
            const c = calculo[i];
            return (
              <div key={i} className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-gray-600 min-w-0 truncate">
                  {roll ? `${roll.fabricName} · ${roll.color}` : "—"}
                  {roll && (
                    <span className="text-gray-400">
                      {" "}
                      ({roll.yieldMPerKg.toLocaleString("pt-BR")} m/kg)
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <input
                    value={folhas[i] ?? ""}
                    onChange={(e) => setFolhas((f) => ({ ...f, [i]: e.target.value }))}
                    inputMode="numeric"
                    placeholder="0"
                    className="w-14 rounded-lg border border-gray-200 px-2 py-1 text-sm text-center"
                  />
                  <span className="text-[11px] text-gray-400 w-24 text-right tabular-nums">
                    {c ? `${c.metros.toFixed(1).replace(".", ",")} m ≈ ` : ""}
                    <b className="text-gray-700">
                      {c ? `${c.kg.toFixed(2).replace(".", ",")} kg` : "—"}
                    </b>
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {avisos.map((a) => (
        <p key={a} className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5">
          ⚠️ {a}
        </p>
      ))}

      {algum && (
        <p className="text-[11px] text-gray-500">
          Total: {totalFolhas} folha(s) ·{" "}
          <b className="text-gray-700">
            {calculo.reduce((a, c) => a + (c?.kg ?? 0), 0).toFixed(2).replace(".", ",")} kg
          </b>{" "}
          (com {num(margem).toLocaleString("pt-BR")}% de margem)
        </p>
      )}

      <div className="flex gap-2">
        <button
          onClick={() =>
            onAplicar(
              calculo.map((c) => (c && c.kg > 0 ? Math.round(c.kg * 100) / 100 : null)),
              planoNome || undefined
            )
          }
          disabled={!algum}
          className="flex-1 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-medium py-2 transition disabled:opacity-50"
        >
          Usar esses kg no corte
        </button>
        <button
          onClick={onFechar}
          className="rounded-xl border border-gray-200 hover:border-gray-300 text-gray-500 text-xs font-medium px-3 py-2 transition"
        >
          Fechar
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- detalhe/ciclo */

function CorteModal({
  corte: c,
  settings,
  faccaoMedia,
  onClose,
}: {
  corte: CorteRow;
  settings: ProdSettings;
  faccaoMedia: number | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function acao(body: Record<string, unknown>, done?: string) {
    setBusy(true);
    setMsg("");
    const res = await fetch(`/api/producao/cortes/${c.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusy(false);
    const d = await res.json().catch(() => ({}));
    if (res.ok) {
      if (done) setMsg(done);
      router.refresh();
      onClose();
    } else {
      setMsg(d.error ?? "Não foi possível salvar.");
    }
  }

  async function apagar() {
    if (!window.confirm("Apagar este corte? O peso volta pro rolo.")) return;
    setBusy(true);
    const res = await fetch(`/api/producao/cortes/${c.id}`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) {
      router.refresh();
      onClose();
    } else {
      const d = await res.json().catch(() => ({}));
      setMsg(d.error ?? "Não foi possível apagar.");
    }
  }

  const badge = STATUS_BADGE[c.status] ?? STATUS_BADGE.ABERTO;

  return (
    <Modal
      titulo={`Corte ${fmtCode(c.code)}`}
      extra={
        <span className={`rounded-full border text-[11px] font-semibold px-2.5 py-0.5 ${badge.cls}`}>
          {badge.label}
        </span>
      }
      onClose={onClose}
    >
      <div className="space-y-4">
        {/* ficha */}
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
          <Info
            k={c.rolos.length > 1 ? "Rolos" : "Tecido"}
            v={c.rolos
              .map((r) => `${r.fabricName} ${r.color} (${r.kg.toLocaleString("pt-BR")} kg)`)
              .join(" · ") || `${c.fabricName} · ${c.fabricColor}`}
          />
          <Info k="Data" v={new Date(c.date).toLocaleDateString("pt-BR")} />
          <Info k="Peso destinado" v={fmtKg(c.plannedKg)} />
          <Info k="Operador" v={c.operator ?? "—"} />
          <Info
            k="Mesa"
            v={c.tableName ? `${c.tableName}${c.tableLengthM ? ` (${c.tableLengthM} m)` : ""}` : "—"}
          />
          <Info
            k="Enfesto"
            v={
              c.lengthM != null
                ? `${fmtM(c.lengthM)}${c.sheets ? ` · ${c.sheets} folhas` : ""}`
                : "—"
            }
          />
          {c.productName && <Info k="Modelo" v={c.productName} />}
          {c.gradeInfo && <Info k="Grade" v={c.gradeInfo} />}
          {c.planName && <Info k="Plano" v={c.planName} />}
        </div>

        {/* etapa: registrar produção */}
        {c.status === "ABERTO" && (
          <FormProducao
            plannedKg={c.plannedKg}
            modeloSugerido={c.productName}
            cores={[...new Set(c.rolos.map((r) => r.color))]}
            busy={busy}
            onSubmit={(usedKg, items, destinoSobra) =>
              acao({ action: "producao", usedKg, items, destinoSobra })
            }
          />
        )}

        {/* etapa: parcial com projeção */}
        {c.status === "PARCIAL" && (
          <>
            <div className="rounded-xl bg-sky-50 border border-sky-200 p-3.5">
              <p className="text-xs font-bold text-sky-800 flex items-center gap-1.5 mb-1">
                <Sparkles className="size-3.5" />
                PROJEÇÃO do motor
              </p>
              <p className="text-sm text-sky-900">
                Cortados <b>{fmtKg(c.usedKg)}</b> → <b>{c.piecesFirst}</b> peças. Restam{" "}
                <b>{fmtKg(Math.max(0, c.plannedKg - c.usedKg))}</b>.
              </p>
              {c.predictedTotal != null ? (
                <p className="text-sm text-sky-900 mt-1">
                  Produção total prevista:{" "}
                  <b className="text-base">{Math.round(c.predictedTotal)} peças</b>
                  {c.predictedMin != null && c.predictedMax != null && (
                    <span className="text-sky-700">
                      {" "}(entre {Math.round(c.predictedMin)} e {Math.round(c.predictedMax)})
                    </span>
                  )}
                  <span className="block text-[11px] text-sky-600 mt-0.5">
                    {c.predictedBasis > 0
                      ? `baseado em ${c.predictedBasis} corte(s) parecido(s) + o rendimento deste corte`
                      : "baseado no rendimento medido neste próprio corte"}
                  </span>
                </p>
              ) : (
                <p className="text-xs text-sky-700 mt-1">Sem base pra projetar ainda.</p>
              )}
            </div>
            <FormFechar
              restKg={Math.max(0, c.plannedKg - c.usedKg)}
              modeloSugerido={c.productName}
              cores={[...new Set(c.rolos.map((r) => r.color))]}
              busy={busy}
              onSubmit={(items) => acao({ action: "fechar", items })}
            />
          </>
        )}

        {/* fechado: resultado + custo */}
        {c.status === "FECHADO" && (
          <>
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-sm text-emerald-900">
              <p className="font-bold text-xs text-emerald-800 mb-1 flex items-center gap-1.5">
                <CheckCircle2 className="size-3.5" /> Resultado
              </p>
              <div className="flex items-center gap-4 flex-wrap">
                {c.predictedTotal != null && (
                  <span>Previsto: <b>{Math.round(c.predictedTotal)}</b></span>
                )}
                <span>Produzido: <b className="text-base">{c.piecesTotal}</b> peças</span>
                {c.errorPieces != null && (
                  <span className={Math.abs(c.errorPieces) <= 2 ? "text-emerald-700" : "text-amber-700"}>
                    Erro: <b>{c.errorPieces > 0 ? "+" : ""}{Math.round(c.errorPieces)}</b> peça(s) → o motor aprendeu
                  </span>
                )}
              </div>
              {c.utilizationPct != null && (
                <p className="mt-1.5 text-xs">
                  ⚖️ Método da balança: <b>{(c.piecesWeightKg ?? 0).toLocaleString("pt-BR")} kg</b> viraram
                  peça de {c.usedKg.toLocaleString("pt-BR")} kg cortados —
                  aproveitamento <b>{c.utilizationPct.toLocaleString("pt-BR")}%</b> ·
                  desperdício <b>{(c.wasteKg ?? 0).toLocaleString("pt-BR")} kg</b>
                </p>
              )}
            </div>
            <Custos corte={c} faccaoMedia={faccaoMedia} busy={busy} onSave={(items) => acao({ action: "custos", items }, "Custos salvos")} />
          </>
        )}

        {/* ocorrências + sobra manual (enquanto não fechado) */}
        <Ocorrencias
          corte={c}
          settings={settings}
          cores={[...new Set(c.rolos.map((r) => r.color))]}
          busy={busy}
          onAdd={(o) => acao({ action: "ocorrencia", ...o })}
        />
        {c.status !== "FECHADO" && (
          <SobraManual
            cores={[...new Set(c.rolos.map((r) => r.color))]}
            busy={busy}
            onAdd={(s) => acao({ action: "sobra", ...s })}
          />
        )}

        {msg && <p className="text-sm text-rose-600 bg-rose-50 rounded-lg px-3 py-2">{msg}</p>}

        {c.status === "ABERTO" && (
          <button
            onClick={apagar}
            disabled={busy}
            className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-rose-600 transition"
          >
            <Trash2 className="size-3.5" /> Apagar corte (devolve o peso ao rolo)
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Editor das linhas de modelo: SKU + cor + tamanho + qtd + peso (balança). */
function EditorModelos({
  linhas,
  setLinhas,
  cores,
}: {
  linhas: LinhaModelo[];
  setLinhas: (l: LinhaModelo[]) => void;
  cores: string[]; // cores dos rolos do corte (sugestões)
}) {
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-[1fr_70px_44px_50px_58px_22px] gap-1 text-[10.5px] uppercase tracking-wide text-gray-400 px-0.5">
        <span>Modelo</span>
        <span>Cor</span>
        <span>Tam</span>
        <span>Qtd</span>
        <span>Peça g</span>
        <span />
      </div>
      <datalist id="cores-corte">
        {cores.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {linhas.map((l, i) => (
        <div key={i} className="grid grid-cols-[1fr_70px_44px_50px_58px_22px] gap-1">
          <input
            value={l.name}
            onChange={(e) => setLinhas(linhas.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))}
            placeholder="Blusa Tule"
            className={inputCls}
          />
          <input
            value={l.color}
            onChange={(e) => setLinhas(linhas.map((x, k) => (k === i ? { ...x, color: e.target.value } : x)))}
            list="cores-corte"
            placeholder={cores[0] ?? "Cor"}
            className={inputCls}
          />
          <input
            value={l.size}
            onChange={(e) => setLinhas(linhas.map((x, k) => (k === i ? { ...x, size: e.target.value } : x)))}
            placeholder="P"
            className={inputCls}
          />
          <input
            value={l.pieces}
            onChange={(e) => setLinhas(linhas.map((x, k) => (k === i ? { ...x, pieces: e.target.value } : x)))}
            inputMode="numeric"
            placeholder="50"
            className={inputCls}
          />
          <input
            value={l.pieceWeightG}
            onChange={(e) => setLinhas(linhas.map((x, k) => (k === i ? { ...x, pieceWeightG: e.target.value } : x)))}
            inputMode="decimal"
            placeholder="200"
            className={inputCls}
          />
          <button
            onClick={() => setLinhas(linhas.filter((_, k) => k !== i))}
            disabled={linhas.length === 1}
            className="text-gray-300 hover:text-rose-500 disabled:opacity-30"
            title="Remover modelo"
          >
            <X className="size-4 mx-auto" />
          </button>
        </div>
      ))}
      <button
        onClick={() =>
          setLinhas([...linhas, { name: "", color: cores.length === 1 ? cores[0] : "", size: "", pieces: "", pieceWeightG: "" }])
        }
        className="text-xs text-brand-600 font-medium underline underline-offset-2"
      >
        + outro modelo/cor/tamanho neste corte
      </button>
      <p className="text-[10.5px] text-gray-400 leading-snug">
        As peças cortadas entram no <b>Estoque de Costura</b> — só viram
        estoque de venda quando forem montadas e lançadas na aba Costura.
      </p>
    </div>
  );
}

/** Caixa de totais do método da balança (aparece quando tudo está pesado). */
function ResumoBalanca({ linhas, kg }: { linhas: LinhaModelo[]; kg: number }) {
  const r = pesagemAoVivo(linhas, kg);
  if (!r) {
    return (
      <p className="text-[10.5px] text-gray-400 leading-snug">
        Preencha o peso da peça (g) em todos os modelos pra apurar o
        aproveitamento — o desperdício sai por subtração, sem pesar retalho.
      </p>
    );
  }
  return (
    <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-2.5 text-xs text-emerald-900">
      ⚖️ Peças pesadas: <b>{r.pesoPecas.toLocaleString("pt-BR")} kg</b> de{" "}
      {kg.toLocaleString("pt-BR")} kg cortados → aproveitamento{" "}
      <b>{r.pct.toLocaleString("pt-BR")}%</b> · desperdício{" "}
      <b>{r.lixo.toLocaleString("pt-BR")} kg</b> (vira descarte no painel)
    </div>
  );
}

function FormProducao({
  plannedKg,
  modeloSugerido,
  cores,
  busy,
  onSubmit,
}: {
  plannedKg: number;
  modeloSugerido: string | null;
  cores: string[];
  busy: boolean;
  onSubmit: (
    usedKg: number,
    items: { name: string; color: string | null; pieces: number; pieceWeightG: number | null }[],
    destinoSobra: "CORTAR_DEPOIS" | "ROLO" | "SOBRA"
  ) => void;
}) {
  const [kg, setKg] = useState(String(plannedKg).replace(".", ","));
  const [porSobra, setPorSobra] = useState(false); // método da balança invertido
  const [sobrouKg, setSobrouKg] = useState("");
  const [destino, setDestino] = useState<"CORTAR_DEPOIS" | "ROLO" | "SOBRA">("ROLO");
  const [linhas, setLinhas] = useState<LinhaModelo[]>([
    { name: modeloSugerido ?? "", color: cores.length === 1 ? cores[0] : "", size: "", pieces: "", pieceWeightG: "" },
  ]);
  const kgNum = parseFloat(kg.replace(",", "."));
  // "sobrou 4 de 15, então cortei 11" — o jeito que a mesa realmente conta
  const sobrouNum = parseFloat(sobrouKg.replace(",", ".")) || 0;
  const cortadoPelaSobra = Math.round((plannedKg - sobrouNum) * 100) / 100;
  const items = linhasParaItems(linhas);
  const parcial = kgNum > 0 && kgNum < plannedKg - 0.01;
  return (
    <div className="rounded-xl border border-gray-200 p-3.5 space-y-2.5">
      <p className="text-xs font-bold text-gray-700">Registrar produção</p>
      <label className="block text-xs font-medium text-gray-600">
        Peso cortado (kg)
        <input value={kg} onChange={(e) => setKg(e.target.value)} inputMode="decimal" className={inputCls + " mt-1"} />
      </label>
      <p className="text-[10.5px] text-gray-400 leading-snug -mt-1">
        Peso cortado = o que saiu do rolo pra mesa, COM as aparas. Se guardou
        uma ponta, pese-a e desconte (ela vira o restante do corte).
      </p>

      {!porSobra ? (
        <button
          onClick={() => setPorSobra(true)}
          className="text-[11px] text-brand-600 font-medium underline underline-offset-2"
        >
          ⚖️ não sei — calcular pelo que sobrou
        </button>
      ) : (
        <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-2.5 space-y-2">
          <p className="text-[11px] font-semibold text-gray-700">
            ⚖️ Pesar o que sobrou (jeito da mesa)
          </p>
          <div className="flex items-center justify-between gap-2 text-[11px] text-gray-600">
            <span>Foi destinado ao corte</span>
            <b className="text-gray-800 tabular-nums">
              {plannedKg.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg
            </b>
          </div>
          <label className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-gray-600">
              Sobrou sem cortar (pese a ponta)
            </span>
            <input
              value={sobrouKg}
              onChange={(e) => setSobrouKg(e.target.value)}
              inputMode="decimal"
              placeholder="0,00"
              className="w-20 rounded-lg border border-gray-200 px-2 py-1 text-sm text-right"
            />
          </label>
          <div className="flex items-center justify-between gap-2 border-t border-brand-100 pt-2">
            <span className="text-[11px] text-gray-600">Então foi cortado</span>
            <b className="text-sm text-brand-800 tabular-nums">
              {cortadoPelaSobra > 0
                ? `${cortadoPelaSobra.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`
                : "—"}
            </b>
          </div>
          <p className="text-[10.5px] text-gray-400 leading-snug">
            A ponta que sobrou volta pro saldo do rolo. Pedaço tirado por defeito
            (furo, mancha) não é isso — registre depois como ocorrência, que ele
            vira sobra reaproveitável.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setKg(cortadoPelaSobra.toFixed(2).replace(".", ","));
                setPorSobra(false);
              }}
              disabled={!(cortadoPelaSobra > 0)}
              className="flex-1 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[11px] font-medium py-1.5 transition disabled:opacity-50"
            >
              Usar {cortadoPelaSobra > 0 ? `${cortadoPelaSobra.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg` : ""}
            </button>
            <button
              onClick={() => setPorSobra(false)}
              className="rounded-lg border border-gray-200 text-gray-500 text-[11px] font-medium px-2.5 py-1.5 transition"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
      <EditorModelos linhas={linhas} setLinhas={setLinhas} cores={cores} />
      <ResumoBalanca linhas={linhas} kg={kgNum} />
      {parcial && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-2.5 space-y-1.5">
          <p className="text-[11px] font-semibold text-sky-900">
            Sobraram {(plannedKg - kgNum).toFixed(2).replace(".", ",")} kg — o que você
            fez com eles?
          </p>
          {(
            [
              {
                id: "ROLO" as const,
                titulo: "Guardei a ponta (volta pro rolo)",
                desc: "não coube outra folha; o saldo volta pro rolo e o corte fecha cobrando só o que foi cortado",
              },
              {
                id: "SOBRA" as const,
                titulo: "Guardei separado (vira sobra)",
                desc: "pedaço solto pra usar em corte pequeno; entra no estoque de sobras com valor",
              },
              {
                id: "CORTAR_DEPOIS" as const,
                titulo: "Vou cortar depois (corte parcial)",
                desc: "o corte continua aberto e o motor projeta quantas peças o restante ainda dá",
              },
            ]
          ).map((op) => (
            <label
              key={op.id}
              className={`flex gap-2 rounded-lg border p-2 cursor-pointer transition ${
                destino === op.id
                  ? "border-sky-400 bg-white"
                  : "border-transparent hover:bg-white/60"
              }`}
            >
              <input
                type="radio"
                checked={destino === op.id}
                onChange={() => setDestino(op.id)}
                className="mt-0.5 accent-sky-600"
              />
              <span className="min-w-0">
                <span className="block text-[11px] font-medium text-gray-800">
                  {op.titulo}
                </span>
                <span className="block text-[10.5px] text-gray-500 leading-snug">
                  {op.desc}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}
      <button
        onClick={() => onSubmit(kgNum, items, parcial ? destino : "CORTAR_DEPOIS")}
        disabled={busy || !(kgNum > 0) || items.length === 0}
        className="w-full rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium py-2.5 transition disabled:opacity-50"
      >
        {!parcial || destino !== "CORTAR_DEPOIS"
          ? "Registrar e fechar corte"
          : "Registrar produção parcial"}
      </button>
    </div>
  );
}

function FormFechar({
  restKg,
  modeloSugerido,
  cores,
  busy,
  onSubmit,
}: {
  restKg: number;
  modeloSugerido: string | null;
  cores: string[];
  busy: boolean;
  onSubmit: (items: { name: string; color: string | null; pieces: number; pieceWeightG: number | null }[]) => void;
}) {
  const [linhas, setLinhas] = useState<LinhaModelo[]>([
    { name: modeloSugerido ?? "", color: cores.length === 1 ? cores[0] : "", size: "", pieces: "", pieceWeightG: "" },
  ]);
  const items = linhasParaItems(linhas);
  return (
    <div className="rounded-xl border border-gray-200 p-3.5 space-y-2.5">
      <p className="text-xs font-bold text-gray-700">
        Usou o restante ({restKg.toFixed(2).replace(".", ",")} kg)? Feche o corte
      </p>
      <EditorModelos linhas={linhas} setLinhas={setLinhas} cores={cores} />
      <ResumoBalanca linhas={linhas} kg={restKg} />
      <button
        onClick={() => onSubmit(items)}
        disabled={busy || items.length === 0}
        className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium py-2.5 transition disabled:opacity-50"
      >
        Fechar corte (compara previsto × real)
      </button>
    </div>
  );
}

function Custos({
  corte: c,
  faccaoMedia,
  busy,
  onSave,
}: {
  corte: CorteRow;
  faccaoMedia: number | null;
  busy: boolean;
  onSave: (items: { name: string; value: number }[]) => void;
}) {
  const [items, setItems] = useState(c.costItems);
  const [nome, setNome] = useState("");
  const [valor, setValor] = useState("");
  const tecidoPorPeca = c.piecesTotal ? c.fabricCost / c.piecesTotal : 0;
  const extras = items.reduce((a, i) => a + i.value, 0);
  // a costura já foi lançada à mão nos extras? então o automático se cala
  // (senão a facção entraria duas vezes no custo completo)
  const faccaoNosExtras = extrasTemFaccao(items);
  const faccaoAuto = faccaoNosExtras ? null : faccaoMedia;
  const nrm = (s: string | null | undefined) =>
    (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  // custo por COR exato: a peça de cada cor paga o rolo da própria cor.
  // Sem cores casando ou sem pesos, vale o rateio global pelo kg útil.
  const custoTecidoCor = new Map<string, number>();
  for (const r of c.rolos) {
    const k = nrm(r.color);
    custoTecidoCor.set(k, (custoTecidoCor.get(k) ?? 0) + r.kg * r.pricePerKg);
  }
  const pesoUtilCor = new Map<string, number>();
  const todosPesados = c.items.length > 0 && c.items.every((i) => i.pieceWeightG && i.pieceWeightG > 0);
  const coresCasam = todosPesados && c.items.every((i) => i.color && custoTecidoCor.has(nrm(i.color)));
  if (coresCasam) {
    for (const i of c.items) {
      const k = nrm(i.color);
      pesoUtilCor.set(k, (pesoUtilCor.get(k) ?? 0) + (i.pieces * (i.pieceWeightG ?? 0)) / 1000);
    }
  }
  const custoKgUtilGlobal =
    c.piecesWeightKg && c.piecesWeightKg > 0 ? c.fabricCost / c.piecesWeightKg : null;
  const kgUtilDe = (color: string | null) => {
    if (coresCasam) {
      const k = nrm(color);
      const peso = pesoUtilCor.get(k) ?? 0;
      return peso > 0 ? (custoTecidoCor.get(k) ?? 0) / peso : 0;
    }
    return custoKgUtilGlobal ?? 0;
  };
  const modelos = todosPesados ? c.items : [];
  return (
    <div className="rounded-xl border border-gray-200 p-3.5">
      <p className="text-xs font-bold text-gray-700 mb-2">Custo por peça</p>
      {custoKgUtilGlobal != null && (
        <p className="text-xs text-gray-600 mb-1.5 rounded-lg bg-gray-50 px-2.5 py-1.5">
          Kg pago: <b>{fmtR$(c.fabricCost / Math.max(c.usedKg, 0.001))}</b> → kg ÚTIL
          (descontado o desperdício): <b className="text-brand-700">{fmtR$(custoKgUtilGlobal)}</b>
          {coresCasam && c.rolos.length > 1 && (
            <span className="block text-[10.5px] text-gray-400">
              custo calculado por cor: cada peça paga o rolo da própria cor
            </span>
          )}
        </p>
      )}
      {modelos.length > 0 && (
        <div className="mb-2 space-y-0.5">
          {modelos.map((m, i) => (
            <p key={i} className="flex items-center justify-between text-xs text-gray-600">
              <span>
                {m.name}
                {m.color ? ` · ${m.color}` : ""}
                {m.size ? ` · ${m.size}` : ""} · {m.pieces} un. ({m.pieceWeightG} g)
              </span>
              <b>{fmtR$(((m.pieceWeightG ?? 0) / 1000) * kgUtilDe(m.color) + extras + (faccaoAuto ?? 0))}/peça</b>
            </p>
          ))}
        </div>
      )}
      {/* separação pedida: custo SÓ TECIDO × custo COMPLETO */}
      <div className="grid grid-cols-2 gap-2 mb-2">
        <div className="rounded-xl bg-gray-50 p-2.5 text-center">
          <p className="text-[10px] uppercase tracking-wide text-gray-400">Só tecido</p>
          <p className="text-base font-bold text-gray-800">{fmtR$(tecidoPorPeca)}<span className="text-[10px] font-normal text-gray-400">/peça</span></p>
        </div>
        <div className="rounded-xl bg-brand-50 p-2.5 text-center">
          <p className="text-[10px] uppercase tracking-wide text-brand-400">Completo</p>
          <p className="text-base font-bold text-brand-700">
            {fmtR$(tecidoPorPeca + extras + (faccaoAuto ?? 0))}
            <span className="text-[10px] font-normal text-brand-400">/peça</span>
          </p>
        </div>
      </div>
      {faccaoAuto != null && (
        <p className="text-[10.5px] text-gray-400 mb-2 leading-snug">
          O completo inclui <b>costura de facção: {fmtR$(faccaoAuto)}/peça</b> —
          média real dos seus lotes fechados (automático).
        </p>
      )}
      {faccaoNosExtras && (
        <p className="text-[10.5px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5 mb-2 leading-snug">
          Você já lançou a costura nos custos extras, então vale o SEU valor —
          não somei a média automática das facções pra não contar duas vezes
          {faccaoMedia != null ? ` (a média dos seus lotes é ${fmtR$(faccaoMedia)}/peça)` : ""}.
        </p>
      )}
      <div className="text-sm text-gray-700 space-y-1">
        <p>
          Tecido: {fmtR$(c.fabricCost)} ÷ {c.piecesTotal} peças ={" "}
          <b>{fmtR$(tecidoPorPeca)}</b>/peça (média)
        </p>
        {items.map((i, idx) => (
          <p key={idx} className="flex items-center justify-between text-xs text-gray-600">
            <span>+ {i.name}: {fmtR$(i.value)}/peça</span>
            <button
              onClick={() => setItems(items.filter((_, k) => k !== idx))}
              className="text-gray-300 hover:text-rose-500"
            >
              <X className="size-3.5" />
            </button>
          </p>
        ))}
        <p className="pt-1 border-t border-gray-100">
          Custo industrial:{" "}
          <b className="text-base text-brand-700">{fmtR$(tecidoPorPeca + extras + (faccaoMedia ?? 0))}</b>/peça
        </p>
      </div>
      <div className="flex gap-2 mt-2">
        <input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Mão de obra" className={inputCls} />
        <input value={valor} onChange={(e) => setValor(e.target.value)} inputMode="decimal" placeholder="R$/peça" className={inputCls + " w-24 shrink-0"} />
        <button
          onClick={() => {
            const v = parseFloat(valor.replace(",", "."));
            if (!nome.trim() || !(v >= 0)) return;
            setItems([...items, { name: nome.trim(), value: v }]);
            setNome("");
            setValor("");
          }}
          className="shrink-0 rounded-xl border border-gray-200 px-3 text-gray-500 hover:border-brand-300"
        >
          <Plus className="size-4" />
        </button>
      </div>
      <button
        onClick={() => onSave(items)}
        disabled={busy}
        className="mt-3 w-full rounded-xl border border-brand-200 bg-brand-50 hover:bg-brand-100 text-brand-700 text-sm font-medium py-2.5 transition disabled:opacity-50"
      >
        Salvar custos
      </button>
    </div>
  );
}

function Ocorrencias({
  corte: c,
  settings,
  cores,
  busy,
  onAdd,
}: {
  corte: CorteRow;
  settings: ProdSettings;
  busy: boolean;
  cores: string[];
  onAdd: (o: { type: string; description: string | null; lostKg: number; color: string | null }) => void;
}) {
  const [tipo, setTipo] = useState(settings.occurrenceTypes[0] ?? "Furo");
  const [desc, setDesc] = useState("");
  const [kg, setKg] = useState("");
  const [cor, setCor] = useState(cores.length === 1 ? cores[0] : "");
  const [form, setForm] = useState(false);
  return (
    <div className="rounded-xl border border-amber-100 bg-amber-50/40 p-3.5">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-amber-800 flex items-center gap-1.5">
          <AlertTriangle className="size-3.5" />
          Ocorrências ({c.occurrences.length})
        </p>
        {c.status !== "FECHADO" && (
          <button onClick={() => setForm(!form)} className="text-xs text-amber-700 font-medium underline underline-offset-2">
            {form ? "fechar" : "+ registrar"}
          </button>
        )}
      </div>
      {c.occurrences.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {c.occurrences.map((o) => (
            <li key={o.id} className="text-xs text-amber-900">
              • <b>{o.type}</b>
              {o.lostKg > 0 && ` — ${o.lostKg.toLocaleString("pt-BR")} kg (virou sobra reaproveitável)`}
              {o.description && ` · ${o.description}`}
            </li>
          ))}
        </ul>
      )}
      {form && (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <select value={tipo} onChange={(e) => setTipo(e.target.value)} className={inputCls}>
              {settings.occurrenceTypes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <input value={kg} onChange={(e) => setKg(e.target.value)} inputMode="decimal" placeholder="Peso perdido (kg)" className={inputCls} />
          </div>
          {cores.length > 1 && (
            <select value={cor} onChange={(e) => setCor(e.target.value)} className={inputCls}>
              <option value="">De qual cor/rolo?</option>
              {cores.map((c2) => (
                <option key={c2}>{c2}</option>
              ))}
            </select>
          )}
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Descrição (opcional)" className={inputCls} />
          <button
            onClick={() => onAdd({ type: tipo, description: desc || null, lostKg: parseFloat(kg.replace(",", ".")) || 0, color: cor || null })}
            disabled={busy}
            className="w-full rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium py-2 transition disabled:opacity-50"
          >
            Registrar ocorrência
          </button>
          <p className="text-[10.5px] text-amber-700 leading-snug">
            O material NÃO vira perda: entra no Estoque de Sobras como disponível.
          </p>
        </div>
      )}
    </div>
  );
}

function SobraManual({
  cores,
  busy,
  onAdd,
}: {
  busy: boolean;
  cores: string[];
  onAdd: (s: { weightKg: number; geometry: string | null; color: string | null }) => void;
}) {
  const [kg, setKg] = useState("");
  const [geo, setGeo] = useState("FAIXA");
  const [cor, setCor] = useState(cores.length === 1 ? cores[0] : "");
  const n = parseFloat(kg.replace(",", "."));
  return (
    <div className="rounded-xl border border-gray-200 p-3.5">
      <p className="text-xs font-bold text-gray-700 mb-2">Registrar sobra (ponta do rolo, retalho...)</p>
      <div className="grid grid-cols-2 gap-2">
        <input value={kg} onChange={(e) => setKg(e.target.value)} inputMode="decimal" placeholder="Peso (kg)" className={inputCls} />
        <select value={geo} onChange={(e) => setGeo(e.target.value)} className={inputCls}>
          <option value="FAIXA">Faixa longa</option>
          <option value="RETANGULO">Retângulo</option>
          <option value="IRREGULAR">Irregular</option>
          <option value="RETALHOS">Retalhos pequenos</option>
        </select>
      </div>
      {cores.length > 1 && (
        <select value={cor} onChange={(e) => setCor(e.target.value)} className={inputCls + " mt-2"}>
          <option value="">De qual cor/rolo?</option>
          {cores.map((c2) => (
            <option key={c2}>{c2}</option>
          ))}
        </select>
      )}
      <button
        onClick={() => onAdd({ weightKg: n, geometry: geo, color: cor || null })}
        disabled={busy || !(n > 0)}
        className="mt-2 w-full rounded-xl border border-gray-200 hover:border-brand-300 text-gray-600 text-sm font-medium py-2 transition disabled:opacity-50"
      >
        Guardar no Estoque de Sobras
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ base */

function Info({ k, v }: { k: string; v: string }) {
  return (
    <p className="text-gray-700">
      <span className="block text-[10.5px] uppercase tracking-wide text-gray-400">{k}</span>
      {v}
    </p>
  );
}

function Modal({
  titulo,
  extra,
  children,
  onClose,
}: {
  titulo: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <Portal><div className="fixed inset-0 z-50 flex items-end md:items-center justify-center pb-[var(--kb,0px)] translate-y-[var(--kbtop,0px)]">
      <div className="absolute inset-0 bg-black/30 animate-fade-in" onClick={onClose} />
      <div className="relative bg-white rounded-t-2xl md:rounded-2xl shadow-pop w-full md:max-w-lg max-h-[calc(100dvh_-_var(--kb,0px)_-_1.5rem)] md:max-h-[85dvh] flex flex-col">
        <div className="flex items-center justify-between gap-2 p-5 pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <h3 className="font-semibold text-lg">{titulo}</h3>
            {extra}
          </div>
          <button onClick={onClose} className="text-gray-400 p-1">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto thin-scroll p-5 pt-4">{children}</div>
      </div>
    </div></Portal>
  );
}
