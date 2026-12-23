import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `benachrichtigungen` (Handoff docs/kernel/module/benachrichtigungen.md): Glocke (Schritt 1), live per Kernel-SSE (Schritt 2).
 * Hört auf Events anderer Module und legt je Person eine Benachrichtigung an. Ungelesene zum selben Bezug werden
 * zusammengeführt (eine Zeile, neuer Zeitstempel): so bleibt der Hörer idempotent, obwohl Events mindestens einmal kommen.
 * Live: nach dem Commit `ctx.echtzeit.an({ nutzer }, "benachrichtigungen.neu", …)`. Wer nicht verbunden ist, sieht sie beim nächsten Abruf.
 */

/** Events, auf die das Modul hört, mit ihrem Schema: nur solche, deren Sender es schon gibt. */
const QUELLEN = {
  "support.antwort": { schema: z.object({ ticketId: z.uuid(), userId: z.uuid() }), an: (d: { userId: string; ticketId: string }) => ({ userId: d.userId, bezug: d.ticketId, daten: { ticketId: d.ticketId } }) },
  // Bezug = Unterhaltung: viele Nachrichten derselben Unterhaltung bleiben eine ungelesene Zeile. Ohne Inhalt (das Event hat keinen).
  "chat.nachricht_gesendet": {
    schema: z.object({ unterhaltungId: z.uuid(), absenderId: z.uuid(), empfaengerId: z.uuid() }),
    an: (d: { unterhaltungId: string; absenderId: string; empfaengerId: string }) => ({ userId: d.empfaengerId, bezug: d.unterhaltungId, daten: { unterhaltungId: d.unterhaltungId, absenderId: d.absenderId } }),
  },
  // Je Person ein Event (matching sendet zwei je Treffer), Bezug = Treffer: zweimal zugestellt bleibt eine Zeile.
  "matching.treffer": { schema: z.object({ trefferId: z.uuid(), userId: z.uuid(), mitId: z.uuid() }), an: (d: { userId: string; trefferId: string; mitId: string }) => ({ userId: d.userId, bezug: d.trefferId, daten: { trefferId: d.trefferId, mitId: d.mitId } }) },
  // Sender: board. Ungelesene Antworten zum selben Beitrag werden eine Zeile (Bezug = Beitrag).
  "board.antwort": { schema: z.object({ beitragId: z.uuid(), antwortId: z.uuid(), von: z.uuid(), an: z.uuid() }), an: (d: { an: string; beitragId: string }) => ({ userId: d.an, bezug: d.beitragId, daten: { beitragId: d.beitragId } }) },
} as const;
type Quelle = keyof typeof QUELLEN;
const NAMEN = Object.keys(QUELLEN) as Quelle[];

export const BenachrichtigungenConfig = z.object({
  /** Welche Events eine Benachrichtigung auslösen. Standard: alle bekannten. */
  events: z.array(z.enum(NAMEN as [Quelle, ...Quelle[]])).default(NAMEN),
}).strict();
export type BenachrichtigungenConfig = z.output<typeof BenachrichtigungenConfig>;

/** Nach so vielen Tagen ohne Änderung gelöscht (Handoff: Vorschlag 90 Tage). */
export const AUFBEWAHRUNG_TAGE = 90;

function db(ctx: ModulKontext<BenachrichtigungenConfig>) {
  if (!ctx.db) throw new Error("benachrichtigungen braucht eine Datenbank");
  return ctx.db;
}

const SPALTEN = `id, typ, bezug, daten, erstellt, aktualisiert, gelesen`;

function hoerer(name: Quelle) {
  return async (d: unknown, ctx: ModulKontext<BenachrichtigungenConfig>) => {
    if (!ctx.config.events.includes(name)) return;
    const q = QUELLEN[name];
    // Die Schemas der Quellen unterscheiden sich; jede `an` bekommt genau ihr eigenes Ergebnis.
    const { userId, bezug, daten } = (q.an as (d: unknown) => { userId: string; bezug: string; daten: object })(q.schema.parse(d));
    // Einfügen/Aktualisieren und Zählen in einer Anweisung (Lasttest-Eval 2026-12: je Chat-Nachricht eine Glocke, vorher
    // 4 Round-Trips). `vorher` zählt im Snapshot der Anweisung, also ohne die neue Zeile: neu eingefügt (xmax = 0) → +1.
    const neu = await db(ctx).tx(null, async (c) => {
      const r = await c.query<Record<string, unknown> & { vorher: number; eingefuegt: boolean }>(
        `WITH z AS (INSERT INTO benachrichtigungen (user_id, typ, bezug, daten) VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (user_id, typ, bezug) WHERE gelesen IS NULL DO UPDATE SET daten = EXCLUDED.daten, aktualisiert = now()
           RETURNING ${SPALTEN}, xmax = 0 AS eingefuegt)
         SELECT z.*, (SELECT count(*)::int FROM benachrichtigungen WHERE user_id = $1 AND gelesen IS NULL) AS vorher FROM z`,
        [userId, name, bezug, JSON.stringify(daten)]);
      const { vorher, eingefuegt, ...benachrichtigung } = r.rows[0]!;
      return { benachrichtigung, ungelesen: vorher + (eingefuegt ? 1 : 0) };
    });
    // Erst nach dem Commit: sonst holt der Browser beim Klick eine Zeile, die es noch nicht gibt.
    ctx.echtzeit.an({ nutzer: userId }, "benachrichtigungen.neu", neu);
  };
}

const ungelesen = async (c: PoolClient, userId: string) =>
  (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM benachrichtigungen WHERE user_id = $1 AND gelesen IS NULL", [userId])).rows[0]!.n;

async function entfernen(ctx: ModulKontext<BenachrichtigungenConfig>, id: string) {
  await db(ctx).tx(null, (c) => c.query("DELETE FROM benachrichtigungen WHERE user_id = $1", [id]));
}

export default defineModul({
  name: "benachrichtigungen",
  version: "0.1.0",
  zweck: "Glocke in der App: sammelt Events anderer Module, liefert per Kernel-SSE aus.",
  status: "live",
  bedarf: { ramMb: 12, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: BenachrichtigungenConfig,
  rechte: [],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Neuigkeiten", pfad: "/benachrichtigungen" }] },
  events: {
    hoert: {
      ...Object.fromEntries(NAMEN.map((n) => [n, hoerer(n)])),
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
    },
  },
  jobs: {
    "alte-loeschen": {
      cron: "41 3 * * *",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, (c) => c.query("DELETE FROM benachrichtigungen WHERE aktualisiert < now() - make_interval(days => $1)", [AUFBEWAHRUNG_TAGE]));
      },
    },
  },
  daten: [
    { tabelle: "benachrichtigungen", personenbezug: ["user_id", "Inhalt (Bezug, Daten)"], zweck: "Hinweise an Nutzer", aufbewahrung: { tage: AUFBEWAHRUNG_TAGE } },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    benachrichtigungen: (await c.query(`SELECT ${SPALTEN} FROM benachrichtigungen WHERE user_id = $1 ORDER BY aktualisiert`, [id])).rows,
  })),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM benachrichtigungen LIMIT 1")); },
  routen: (ctx) => [
    {
      // Nur eigene; geprüft hier, weil es kein Recht dafür gibt.
      methode: "GET", pfad: "/api/benachrichtigungen", oeffentlich: true,
      query: z.object({ ungelesen: z.literal("1").optional() }).strict(),
      handler: async ({ query, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        return db(ctx).tx(nutzer.id, async (c) => ({
          benachrichtigungen: (await c.query(
            `SELECT ${SPALTEN} FROM benachrichtigungen WHERE user_id = $1 AND ($2 = false OR gelesen IS NULL) ORDER BY aktualisiert DESC LIMIT 100`,
            [nutzer.id, query.ungelesen === "1"])).rows,
          ungelesen: await ungelesen(c, nutzer.id),
        }));
      },
    },
    {
      // Ohne ids: alle eigenen als gelesen. Fremde IDs ändern nichts.
      methode: "POST", pfad: "/api/benachrichtigungen/gelesen", oeffentlich: true,
      body: z.object({ ids: z.array(z.uuid()).max(500).optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const r = await db(ctx).tx(nutzer.id, async (c) => {
          const u = await c.query(
            "UPDATE benachrichtigungen SET gelesen = now() WHERE user_id = $1 AND gelesen IS NULL AND ($2::uuid[] IS NULL OR id = ANY ($2))",
            [nutzer.id, body.ids ?? null]);
          return { gelesen: u.rowCount ?? 0, ungelesen: await ungelesen(c, nutzer.id) };
        });
        // Andere offene Tabs der Person zählen die Glocke mit.
        if (r.gelesen) ctx.echtzeit.an({ nutzer: nutzer.id }, "benachrichtigungen.gelesen", { ungelesen: r.ungelesen });
        return { gelesen: r.gelesen };
      },
    },
  ],
});
