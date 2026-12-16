import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, type ModulKontext } from "@mylib/kernel";
import { gewichte, tokens } from "./tokens";

/**
 * Modul `suche`: Volltextsuche über die Inhalte anderer Module (docs/kernel/module/suche.md).
 * Schritt 1: Index-Tabelle mit Trigrammen (pg_trgm), Suche mit Rechteprüfung, `indexiere`/`entferne`.
 * Schritt 2: Quellmodule melden den Port `suchindex`; ihre Events lösen aus, dass suche den aktuellen Stand abfragt.
 * Schritt 3: BM25 über Wortstämme (`terme`), Trigramme bleiben für Teilwörter und Tippfehler.
 */

export const SuchConfig = z.object({
  /** Module, die indexiert werden. Fehlt das Feld: alle aktiven `nutzt`-Partner mit Port `suchindex`. */
  quellen: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,30}$/)).max(50).optional(),
}).strict();
type Config = z.output<typeof SuchConfig>;
type Ctx = ModulKontext<Config>;

export const Eintrag = z.object({
  modul: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
  refId: z.string().min(1).max(200),
  titel: z.string().max(500),
  text: z.string().max(100_000).default(""),
  pfad: z.string().regex(/^\/[^/]/, "nur relative Pfade"),
  sichtbarkeit: z.union([z.literal("oeffentlich"), z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/)]),
  besitzer: z.uuid().nullable().default(null),
});
export type Eintrag = z.input<typeof Eintrag>;

/** Legt einen Eintrag samt Wortstämmen an oder ersetzt ihn (idempotent, für Event-Hörer). Eine Transaktion des Aufrufers. */
export async function indexiere(c: PoolClient, e: Eintrag): Promise<void> {
  const x = Eintrag.parse(e);
  const { terme, laenge } = gewichte(x.titel, x.text);
  await c.query(
    `INSERT INTO eintraege (modul, ref_id, titel, text, pfad, sichtbarkeit, besitzer, laenge) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (modul, ref_id) DO UPDATE SET titel = EXCLUDED.titel, text = EXCLUDED.text, pfad = EXCLUDED.pfad,
       sichtbarkeit = EXCLUDED.sichtbarkeit, besitzer = EXCLUDED.besitzer, laenge = EXCLUDED.laenge, aktualisiert = now()`,
    [x.modul, x.refId, x.titel, x.text, x.pfad, x.sichtbarkeit, x.besitzer, laenge]);
  await c.query("DELETE FROM terme WHERE modul = $1 AND ref_id = $2", [x.modul, x.refId]);
  if (terme.size) {
    await c.query(
      "INSERT INTO terme (modul, ref_id, term, anzahl) SELECT $1, $2, t, a FROM unnest($3::text[], $4::int[]) AS u(t, a) WHERE length(t) <= 100",
      [x.modul, x.refId, [...terme.keys()], [...terme.values()]]);
  }
}

/** Entfernt den Eintrag; seine Wortstämme gehen per ON DELETE CASCADE mit. */
export async function entferne(c: PoolClient, modul: string, refId: string): Promise<void> {
  await c.query("DELETE FROM eintraege WHERE modul = $1 AND ref_id = $2", [modul, refId]);
}

/** LIKE-Muster aus Nutzertext: %, _ und \ sind Zeichen, keine Platzhalter. */
const likeMuster = (s: string) => `%${s.replace(/[\\%_]/g, (z) => "\\" + z)}%`;

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("suche braucht eine Datenbank");
  return ctx.db;
}

async function loescheVon(personId: string, ctx: Ctx): Promise<void> {
  await db(ctx).tx(null, (c) => c.query("DELETE FROM eintraege WHERE besitzer = $1", [personId]));
}

/** Port `suchindex` eines Quellmoduls (Vertrag: AGENTS.md). Ein Eintrag mit ungültigen Feldern wird übersprungen, ohne Inhalt im Log. */
type Port = (ein: { id?: string; nach?: string }) => Promise<{ eintraege: unknown[]; weiter: string | null }>;
const QuellEintrag = Eintrag.omit({ modul: true });

/** Aktive Quellen: Partner mit Port `suchindex`, bei gesetzter Config nur die genannten. */
function quellen(ctx: Ctx): Map<string, Port> {
  const m = new Map<string, Port>();
  for (const [name, p] of Object.entries(ctx.ports)) {
    const f = (p as { suchindex?: Port }).suchindex;
    if (f && (ctx.config.quellen === undefined || ctx.config.quellen.includes(name))) m.set(name, f);
  }
  return m;
}

function gueltig(ctx: Ctx, modul: string, roh: unknown[]): Eintrag[] {
  const ok: Eintrag[] = [];
  let verworfen = 0;
  for (const r of roh) {
    const e = QuellEintrag.safeParse(r);
    if (e.success) ok.push({ ...e.data, modul }); else verworfen++;
  }
  if (verworfen) ctx.log("warn", "suche: ungültige Einträge der Quelle übersprungen", { modul, verworfen });
  return ok;
}

/** Hörer: fragt die Quelle nach dem aktuellen Stand der einen Seite. Das Event ist nur der Auslöser, die Reihenfolge ist egal. */
async function abgleichen(ctx: Ctx, modul: string, id: string): Promise<void> {
  const port = quellen(ctx).get(modul);
  if (!port) return;
  const r = await port({ id });
  const eintraege = gueltig(ctx, modul, r.eintraege).filter((e) => e.refId === id);
  await db(ctx).tx(null, async (c) => {
    if (eintraege.length === 0) await entferne(c, modul, id);
    for (const e of eintraege) await indexiere(c, e);
  });
}

const SeiteGeaendert = z.object({ pfad: z.string().min(1).max(200) });

async function neuaufbau(ctx: Ctx): Promise<void> {
  const aktiv = quellen(ctx);
  const start = (await db(ctx).tx(null, (c) => c.query<{ t: Date }>("SELECT clock_timestamp() AS t"))).rows[0]!.t;
  for (const [modul, port] of aktiv) {
    let nach: string | undefined;
    do {
      const r = await port(nach === undefined ? {} : { nach });
      const seite = gueltig(ctx, modul, r.eintraege);
      await db(ctx).tx(null, async (c) => { for (const e of seite) await indexiere(c, e); });
      nach = r.weiter ?? undefined;
    } while (nach !== undefined);
    // Erst nach dem vollständigen Lesen: ein Fehler mittendrin (Retry) löscht nichts.
    await db(ctx).tx(null, (c) => c.query("DELETE FROM eintraege WHERE modul = $1 AND aktualisiert < $2", [modul, start]));
  }
  await db(ctx).tx(null, (c) => c.query("DELETE FROM eintraege WHERE modul <> ALL($1::text[])", [[...aktiv.keys()]]));
}

/** Auszug aus dem Text um den ersten Treffer: Klartext (kein HTML), Leerraum zusammengezogen, höchstens 160 Zeichen. */
export function auszug(text: string, q: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return "";
  const klein = t.toLowerCase();
  const suche = [q, ...q.split(/\s+/)].map((x) => x.trim()).filter(Boolean);
  const pos = suche.map((x) => klein.indexOf(x)).find((i) => i >= 0) ?? 0;
  const von = Math.max(0, pos - 40);
  const teil = t.slice(von, von + 160);
  return `${von > 0 ? "…" : ""}${teil}${von + 160 < t.length ? "…" : ""}`;
}

const K1 = 1.4; // BM25-Standardwerte (Snippet bm25-suche-deutsch-englisch), keine Saos-Werte
const B = 0.75;

export default defineModul({
  name: "suche",
  version: "0.1.0",
  zweck: "Volltextsuche über die Inhalte anderer Module, Treffer nur mit Leserecht.",
  status: "live",
  bedarf: { ramMb: 5, cpuKerne: 0, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  nutzt: ["inhalte"],
  config: SuchConfig,
  rechte: ["suche.verwalten"],
  migrationen: join(__dirname, "../sql"),
  ui: { seiten: "./ui/seiten", bloecke: "./ui/bloecke" },
  events: {
    hoert: {
      "konto.geloescht": async (daten, ctx) => { await loescheVon(z.object({ id: z.uuid() }).parse(daten).id, ctx as Ctx); },
      "inhalte.seite_geaendert": async (daten, ctx) => { await abgleichen(ctx as Ctx, "inhalte", SeiteGeaendert.parse(daten).pfad); },
    },
  },
  jobs: {
    // Kein Cron: ein fester Zeitpunkt wäre ein Saos-Wert. Ausgelöst über POST /api/suche/neuaufbau.
    neuaufbau: { policy: "singleton", handler: async (_d, ctx) => { await neuaufbau(ctx as Ctx); } },
  },
  daten: [
    { tabelle: "eintraege", personenbezug: ["besitzer", "Inhalte des Quellmoduls"], zweck: "Suche", aufbewahrung: "bis-loeschung" },
    { tabelle: "terme", personenbezug: ["besitzer (über eintraege)", "Wortstämme der Inhalte"], zweck: "Suche (BM25)", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => (await db(ctx as Ctx).tx(null, (c) => c.query(
    "SELECT modul, ref_id, titel, pfad, aktualisiert FROM eintraege WHERE besitzer = $1 ORDER BY modul, ref_id", [personId]))).rows,
  loeschen: (personId, ctx) => loescheVon(personId, ctx as Ctx),
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT similarity('a', 'b'), (SELECT count(*) FROM eintraege), (SELECT count(*) FROM terme)")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/suche", oeffentlich: true, rate: { max: 60, fensterSek: 60 },
      query: z.object({ q: z.string().trim().min(2).max(100), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict(),
      handler: async ({ query, nutzer }) => {
        const q = query.q.toLowerCase();
        const rechte = nutzer ? [...nutzer.rechte] : [];
        const qt = [...new Set(tokens(query.q))];
        const { rows } = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query<{ modul: string; ref_id: string; titel: string; text: string; pfad: string }>(
          // Rechte-Filter zuerst (sichtbar: öffentlich, mit Recht oder eigener Eintrag). BM25 nur über sichtbare Treffer;
          // N, avgdl und df zählen den ganzen Index (kein Inhalt fließt ab, nur die Reihenfolge der sichtbaren Treffer hängt daran).
          `WITH sichtbar AS (
             SELECT * FROM eintraege
              WHERE (sichtbarkeit = 'oeffentlich' OR sichtbarkeit = ANY($2::text[]) OR (besitzer IS NOT NULL AND besitzer = $3::uuid))
                AND (sichtbarkeit = 'oeffentlich' OR besitzer IS NULL OR besitzer = $3::uuid)
           ), stat AS (
             SELECT count(*)::float8 AS n, GREATEST(avg(laenge), 1)::float8 AS avgdl FROM eintraege
           ), df AS (
             SELECT term, count(*)::float8 AS df FROM terme WHERE term = ANY($6::text[]) GROUP BY term
           ), bm AS (
             SELECT t.modul, t.ref_id,
                    sum(ln(1 + (stat.n - df.df + 0.5) / (df.df + 0.5)) * (t.anzahl * ($7::float8 + 1))
                        / (t.anzahl + $7::float8 * (1 - $8::float8 + $8::float8 * e.laenge / stat.avgdl))) AS bm25
               FROM terme t
               JOIN df ON df.term = t.term
               JOIN sichtbar e ON e.modul = t.modul AND e.ref_id = t.ref_id
               CROSS JOIN stat
              WHERE t.term = ANY($6::text[])
              GROUP BY t.modul, t.ref_id
           )
           SELECT e.modul, e.ref_id, e.titel, e.text, e.pfad
             FROM sichtbar e LEFT JOIN bm ON bm.modul = e.modul AND bm.ref_id = e.ref_id
            WHERE bm.bm25 IS NOT NULL OR e.such_text ILIKE $4 OR $1 <% e.such_text
            ORDER BY COALESCE(bm.bm25, 0) DESC, word_similarity($1, e.such_text) DESC, e.aktualisiert DESC
            LIMIT $5`,
          [q, rechte, nutzer?.id ?? null, likeMuster(q), query.limit, qt, K1, B]));
        return { treffer: rows.map((r) => ({ modul: r.modul, id: r.ref_id, titel: r.titel, pfad: r.pfad, auszug: auszug(r.text, q) })) };
      },
    },
    {
      methode: "POST", pfad: "/api/suche/neuaufbau", recht: "suche.verwalten", body: z.object({}).strict(),
      handler: async ({ nutzer }) => {
        await db(ctx).tx(nutzer?.id ?? null, (c) => ctx.audit.log(c, { aktion: "neuaufbau_gestartet" }));
        await ctx.jobs.senden("neuaufbau", {}, { schluessel: "neuaufbau" });
        return new Antwort(202, { gestartet: true });
      },
    },
  ],
});
