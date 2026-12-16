import { join } from "node:path";
import { z } from "zod";
import { defineModul, Fehlerbremse, type ModulKontext } from "@mylib/kernel";
import { FakeAnbieter, type Anbieter, type Anfrage, type Ergebnis } from "./anbieter";
import { BUCHSTABEN, cacheSchluessel, einstufPrompt, leseUrteil } from "./einstufen";

/**
 * Modul `llm`: gemeinsamer Dienst für Modelle (docs/kernel/module/llm.md).
 * Schritt 1: Manifest, Anbieter-Schnittstelle, Fake-Anbieter, Lizenz-Liste, Aufruf-Protokoll (nur Metadaten).
 * Schritt 2: Einstufen per Ein-Buchstaben-Antwort mit Urteils-Cache (nur Hash, 30 Tage).
 * Ports `einstufen` und `erzeugen` für andere Module (ctx.ports.llm.*), ohne SSE.
 * Wo der Modellserver läuft, ist offen: kein Host, keine URL.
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

export class EinstufFehler extends Error {
  override name = "EinstufFehler";
}

/**
 * Text einer von 2–26 Kategorien zuordnen. Gleiches Modell + gleiche Kategorien + gleicher Text → Antwort aus dem Cache,
 * ohne Modellaufruf. Unklare Antwort → EinstufFehler (nicht gecacht).
 */
export async function einstufen(ctx: Ctx, text: string, labels: readonly string[]): Promise<{ label: string; ausCache: boolean }> {
  if (labels.length < 2 || labels.length > BUCHSTABEN.length) throw new EinstufFehler(`2 bis ${BUCHSTABEN.length} Kategorien nötig`);
  if (new Set(labels).size !== labels.length) throw new EinstufFehler("Kategorien doppelt");
  const schluessel = cacheSchluessel(ctx.config.modelle.einstufen, labels, text);
  const treffer = await ctx.db?.tx(null, (c) => c.query<{ label: string }>(
    "SELECT label FROM urteile_cache WHERE schluessel = $1 AND zeit > now() - interval '30 days'", [schluessel]));
  if (treffer?.rows[0] && labels.includes(treffer.rows[0].label)) return { label: treffer.rows[0].label, ausCache: true };
  const { text: antwort } = await rufe(ctx, "einstufen", { nachrichten: einstufPrompt(text, labels), maxTokens: 1, temperatur: 0 });
  const label = leseUrteil(antwort, labels);
  if (label === null) throw new EinstufFehler("Modell hat keine gültige Kategorie geliefert");
  await ctx.db?.tx(null, (c) => c.query(
    "INSERT INTO urteile_cache (schluessel, label) VALUES ($1, $2) ON CONFLICT (schluessel) DO UPDATE SET label = EXCLUDED.label, zeit = now()",
    [schluessel, label]));
  return { label, ausCache: false };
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
  status: "live",
  bedarf: { ramMb: 4, cpuKerne: 0.4, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: LlmConfig,
  rechte: ["llm.einstellen"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  ports: {
    // Prüfen keine Nutzerrechte: der aufrufende Code ist dafür verantwortlich. EinstufFehler und 503 der Bremse kommen unverändert durch.
    einstufen: {
      ein: z.object({ text: z.string().min(1).max(100_000), labels: z.array(z.string().min(1).max(100)).min(2).max(BUCHSTABEN.length) }).strict(),
      aus: z.object({ label: z.string(), ausCache: z.boolean() }).strict(),
      fn: ({ text, labels }: { text: string; labels: string[] }, ctx) => einstufen(ctx as Ctx, text, labels),
    },
    erzeugen: {
      ein: z.object({
        nachrichten: z.array(z.object({ rolle: z.enum(["system", "nutzer", "assistent"]), text: z.string().max(100_000) }).strict()).min(1).max(50),
        maxTokens: z.number().int().min(1).max(8192).optional(),
      }).strict(),
      aus: z.object({ text: z.string() }).strict(),
      fn: async (a: { nachrichten: { rolle: "system" | "nutzer" | "assistent"; text: string }[]; maxTokens?: number }, ctx) => {
        const { text } = await rufe(ctx as Ctx, "erzeugen", { nachrichten: a.nachrichten, ...(a.maxTokens !== undefined ? { maxTokens: a.maxTokens } : {}) });
        return { text };
      },
    },
  },
  jobs: {
    // Protokoll 90 Tage, Urteile 30 Tage.
    aufraeumen: {
      cron: "41 4 * * *",
      handler: async (_d, ctx) => {
        await ctx.db?.tx(null, async (c) => {
          await c.query("DELETE FROM aufrufe WHERE zeit < now() - interval '90 days'");
          await c.query("DELETE FROM urteile_cache WHERE zeit < now() - interval '30 days'");
        });
      },
    },
  },
  // Das Protokoll enthält weder Text noch Nutzer-ID. Der Cache enthält einen Hash des Textes (für das
  // Verarbeitungsverzeichnis aufgeführt), aber keine Nutzer-ID: einer Person zuordnen lässt er sich nicht, also gibt es
  // nichts zu exportieren oder gezielt zu löschen. Er verfällt nach 30 Tagen.
  daten: [
    { tabelle: "urteile_cache", personenbezug: ["Hash des eingestuften Textes, kein Klartext"], zweck: "Wiederholte Einstufung sparen", aufbewahrung: { tage: 30 } },
  ],
  export: async () => [],
  loeschen: async () => {},
  smoke: async (ctx) => {
    const s = await status(ctx);
    if (!s.erreichbar) throw new Error(`Modellserver nicht erreichbar: ${s.fehler}`);
    for (const [zweck, m] of Object.entries(s.modelle)) if (!m.geladen) throw new Error(`Modell für ${zweck} nicht geladen: ${m.name}`);
  },
  routen: (ctx) => [
    { methode: "GET", pfad: "/api/llm/status", recht: "llm.einstellen", handler: () => status(ctx) },
  ],
});
