import { join } from "node:path";
import { z } from "zod";
import { defineModul, Fehlerbremse, type ModulKontext } from "@mylib/kernel";
import { FakeAnbieter, type Anbieter, type Anfrage, type Ergebnis } from "./anbieter";

/**
 * Modul `llm`: gemeinsamer Dienst für Modelle (docs/kernel/module/llm.md).
 * Schritt 1: Manifest, Anbieter-Schnittstelle, Fake-Anbieter, Lizenz-Liste, Aufruf-Protokoll (nur Metadaten).
 * Wo der Modellserver läuft, ist offen: kein Host, keine URL. Andere Module erreichen llm erst, wenn Ports entschieden sind.
 */

/**
 * Nur Modelle mit MIT- oder Apache-2.0-Lizenz (Abnahme im Handoff). Ein Eintrag braucht einen Beleg zur Lizenz
 * des genauen Modells, nicht der Familie: Lizenzen wechseln je Variante.
 */
export const ERLAUBTE_MODELLE: Readonly<Record<string, { readonly lizenz: "MIT" | "Apache-2.0"; readonly beleg: string }>> = {
  fake: { lizenz: "MIT", beleg: "Testanbieter dieses Moduls, kein echtes Modell" },
};

const Modell = z.string().refine((m) => Object.hasOwn(ERLAUBTE_MODELLE, m), "Modell steht nicht in der Lizenz-Liste (ERLAUBTE_MODELLE)");

export const LlmConfig = z.object({
  anbieter: z.discriminatedUnion("art", [
    z.object({ art: z.literal("fake"), antworten: z.record(z.string(), z.string()).optional() }).strict(),
  ]).default({ art: "fake" }),
  modelle: z.object({ einstufen: Modell.default("fake"), erzeugen: Modell.default("fake") }).strict().default({ einstufen: "fake", erzeugen: "fake" }),
  /** Wie lange ein Aufruf höchstens dauern darf. */
  timeoutMs: z.number().int().min(100).max(600_000).default(60_000),
}).strict();
export type LlmConfig = z.output<typeof LlmConfig>;
type Ctx = ModulKontext<LlmConfig>;

interface Laufzeit {
  readonly anbieter: Anbieter;
  readonly bremse: Fehlerbremse;
}
const laufzeiten = new WeakMap<object, Laufzeit>();

/** Für Tests: eigenen Anbieter setzen (z. B. einen Fake mit Fehlern). */
export function setzeAnbieter(ctx: Ctx, anbieter: Anbieter): void {
  laufzeiten.set(ctx, { anbieter, bremse: new Fehlerbremse("llm") });
}

function laufzeit(ctx: Ctx): Laufzeit {
  let l = laufzeiten.get(ctx);
  if (!l) {
    l = { anbieter: new FakeAnbieter({ antworten: ctx.config.anbieter.antworten }), bremse: new Fehlerbremse("llm") };
    laufzeiten.set(ctx, l);
  }
  return l;
}

/**
 * Ein Aufruf ans Modell mit Timeout und Fehlerbremse (k13: nach 5 Fehlern in Folge sofort 503 statt warten).
 * Protokolliert nur Zweck, Modell, Dauer, Tokens, Erfolg; nie Prompt oder Antwort.
 */
export async function rufe(ctx: Ctx, zweck: "einstufen" | "erzeugen", a: Omit<Anfrage, "modell" | "signal">): Promise<Ergebnis> {
  const { anbieter, bremse } = laufzeit(ctx);
  const modell = ctx.config.modelle[zweck];
  const start = performance.now();
  let ergebnis: Ergebnis | undefined;
  try {
    ergebnis = await bremse.aufruf(() => anbieter.erzeugen({ ...a, modell, signal: AbortSignal.timeout(ctx.config.timeoutMs) }));
    return ergebnis;
  } finally {
    await ctx.db?.tx(null, (c) => c.query(
      "INSERT INTO aufrufe (zweck, modell, dauer_ms, tokens_ein, tokens_aus, ok) VALUES ($1, $2, $3, $4, $5, $6)",
      [zweck, modell, Math.round(performance.now() - start), ergebnis?.tokensEin ?? null, ergebnis?.tokensAus ?? null, ergebnis !== undefined]))
      .catch((e: Error) => ctx.log("warn", "llm: Aufruf nicht protokolliert", { fehler: e.message }));
  }
}

async function status(ctx: Ctx) {
  const { anbieter, bremse } = laufzeit(ctx);
  let geladen: string[] | null = null;
  let fehler: string | undefined;
  try {
    geladen = await anbieter.modelle();
  } catch (e) {
    fehler = (e as Error).message;
  }
  const letzte24h = ctx.db
    ? (await ctx.db.tx(null, (c) => c.query<{ zweck: string; anzahl: number; fehler: number }>(
      `SELECT zweck, count(*)::int AS anzahl, count(*) FILTER (WHERE NOT ok)::int AS fehler
         FROM aufrufe WHERE zeit > now() - interval '24 hours' GROUP BY zweck ORDER BY zweck`))).rows
    : [];
  return {
    anbieter: anbieter.art,
    erreichbar: geladen !== null,
    ...(fehler ? { fehler } : {}),
    bremse: bremse.zustand,
    modelle: Object.fromEntries(Object.entries(ctx.config.modelle).map(([zweck, m]) => [zweck, {
      name: m, lizenz: ERLAUBTE_MODELLE[m]!.lizenz, geladen: geladen?.includes(m) ?? false,
    }])),
    letzte24h,
  };
}

export default defineModul({
  name: "llm",
  version: "0.1.0",
  zweck: "Gemeinsamer Dienst für Sprachmodelle: Anbieter-Schnittstelle, Lizenz-Liste, Aufruf-Protokoll.",
  braucht: [],
  config: LlmConfig,
  rechte: ["llm.einstellen"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  jobs: {
    // Protokoll nur 90 Tage.
    aufraeumen: {
      cron: "41 4 * * *",
      handler: async (_d, ctx) => { await ctx.db?.tx(null, (c) => c.query("DELETE FROM aufrufe WHERE zeit < now() - interval '90 days'")); },
    },
  },
  // Das Protokoll enthält weder Text noch Nutzer-ID. Der Urteils-Cache (Schritt 2) speichert nur Hashes.
  daten: "keine",
  smoke: async (ctx) => {
    const s = await status(ctx);
    if (!s.erreichbar) throw new Error(`Modellserver nicht erreichbar: ${s.fehler}`);
    for (const [zweck, m] of Object.entries(s.modelle)) if (!m.geladen) throw new Error(`Modell für ${zweck} nicht geladen: ${m.name}`);
  },
  routen: (ctx) => [
    { methode: "GET", pfad: "/api/llm/status", recht: "llm.einstellen", handler: () => status(ctx) },
  ],
});
