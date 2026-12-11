import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { defineModul, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `suche`: Volltextsuche über die Inhalte anderer Module (docs/kernel/module/suche.md).
 * Schritt 1: Index-Tabelle mit Trigrammen (pg_trgm), Suche mit Rechteprüfung, `indexiere`/`entferne` für die Hörer.
 * Schritt 2 (Events der Quellmodule füllen den Index) wartet auf katalog, inhalte, board; Schritt 3: BM25.
 */

type Ctx = ModulKontext<Record<string, never>>;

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

/** Legt einen Eintrag an oder ersetzt ihn (idempotent, für Event-Hörer). */
export async function indexiere(c: PoolClient, e: Eintrag): Promise<void> {
  const x = Eintrag.parse(e);
  await c.query(
    `INSERT INTO eintraege (modul, ref_id, titel, text, pfad, sichtbarkeit, besitzer) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (modul, ref_id) DO UPDATE SET titel = EXCLUDED.titel, text = EXCLUDED.text, pfad = EXCLUDED.pfad,
       sichtbarkeit = EXCLUDED.sichtbarkeit, besitzer = EXCLUDED.besitzer, aktualisiert = now()`,
    [x.modul, x.refId, x.titel, x.text, x.pfad, x.sichtbarkeit, x.besitzer]);
}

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

export default defineModul({
  name: "suche",
  version: "0.1.0",
  zweck: "Volltextsuche über die Inhalte anderer Module, Treffer nur mit Leserecht.",
  status: "in-arbeit",
  bedarf: { ramMb: 1, cpuKerne: 0, diskMb: 1, gpu: false, gemessenAm: "2026-12-11", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.6-200.fc44.x86_64" },
  braucht: [],
  rechte: [],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    hoert: {
      "konto.geloescht": async (daten, ctx) => { await loescheVon(z.object({ id: z.uuid() }).parse(daten).id, ctx); },
    },
  },
  daten: [
    { tabelle: "eintraege", personenbezug: ["besitzer", "Inhalte des Quellmoduls"], zweck: "Suche", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => (await db(ctx).tx(null, (c) => c.query(
    "SELECT modul, ref_id, titel, pfad, aktualisiert FROM eintraege WHERE besitzer = $1 ORDER BY modul, ref_id", [personId]))).rows,
  loeschen: loescheVon,
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT similarity('a', 'b'), count(*) FROM eintraege")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/suche", oeffentlich: true, rate: { max: 60, fensterSek: 60 },
      query: z.object({ q: z.string().trim().min(2).max(100), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict(),
      handler: async ({ query, nutzer }) => {
        const q = query.q.toLowerCase();
        const rechte = nutzer ? [...nutzer.rechte] : [];
        const { rows } = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query<{ modul: string; ref_id: string; titel: string; pfad: string; score: number }>(
          // Sichtbar: öffentlich, mit Recht oder eigener Eintrag. Treffer: Teilwort (ILIKE, Trigramm-Index) oder ähnliches Wort (Tippfehler).
          `SELECT modul, ref_id, titel, pfad, word_similarity($1, such_text) AS score
             FROM eintraege
            WHERE (sichtbarkeit = 'oeffentlich' OR sichtbarkeit = ANY($2::text[]) OR (besitzer IS NOT NULL AND besitzer = $3::uuid))
              AND (sichtbarkeit = 'oeffentlich' OR besitzer IS NULL OR besitzer = $3::uuid)
              AND (such_text ILIKE $4 OR $1 <% such_text)
            ORDER BY score DESC, aktualisiert DESC
            LIMIT $5`,
          [q, rechte, nutzer?.id ?? null, likeMuster(q), query.limit]));
        return { treffer: rows.map((r) => ({ modul: r.modul, id: r.ref_id, titel: r.titel, pfad: r.pfad })) };
      },
    },
  ],
});
