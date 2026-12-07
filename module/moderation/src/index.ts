import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `moderation` (Handoff docs/kernel/module/moderation.md), Schritt 1: Meldungen.
 * Sperren, Strikes und Auto-Sperre kommen mit Schritt 2, der Wortfilter danach.
 * Herkunft der Gründe: skeletons/s4-community/backend/src/modules/core/moderation/entities/report.entity.ts (ReportReason).
 */

export const BEARBEITEN = "moderation.bearbeiten";
const GRUND = /^[a-z][a-z0-9_]{0,29}$/;

export const ModerationConfig = z.object({
  /** Wählbare Gründe beim Melden. */
  gruende: z.array(z.string().regex(GRUND)).min(1).default(["belaestigung", "spam", "fake", "sexuell", "gewalt", "sonstiges"]),
  /** Höchstens so viele Meldungen pro Person in 24 Stunden. */
  meldungenProTag: z.number().int().positive().default(20),
}).strict();
export type ModerationConfig = z.output<typeof ModerationConfig>;

/** Meldungen werden nach so vielen Tagen gelöscht (Handoff: Vorschlag 12 Monate). */
export const AUFBEWAHRUNG_TAGE = 365;

function db(ctx: ModulKontext<ModerationConfig>) {
  if (!ctx.db) throw new Error("moderation braucht eine Datenbank");
  return ctx.db;
}

const SPALTEN = `id, melder_id AS "melderId", gemeldet_id AS "gemeldetId", quelle, inhalt_id AS "inhaltId", grund, text, status,
  erstellt, bearbeitet_von AS "bearbeitetVon", bearbeitet, notiz`;

async function entfernen(ctx: ModulKontext<ModerationConfig>, id: string) {
  await db(ctx).tx(null, (c) => c.query("DELETE FROM meldungen WHERE melder_id = $1 OR gemeldet_id = $1", [id]));
}

export default defineModul({
  name: "moderation",
  version: "0.1.0",
  zweck: "Meldungen, Strikes, Sperren, Wortfilter.",
  braucht: [],
  config: ModerationConfig,
  rechte: [BEARBEITEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  events: {
    hoert: {
      // Idempotent: ein zweites Mal löscht nichts mehr.
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
    },
  },
  jobs: {
    "alte-meldungen-loeschen": {
      cron: "23 3 * * *",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, (c) => c.query("DELETE FROM meldungen WHERE erstellt < now() - make_interval(days => $1)", [AUFBEWAHRUNG_TAGE]));
      },
    },
  },
  daten: [
    { tabelle: "meldungen", personenbezug: ["melder_id", "gemeldet_id", "grund", "text"], zweck: "Schutz der Community", aufbewahrung: { tage: AUFBEWAHRUNG_TAGE } },
  ],
  // Eigene Meldungen vollständig; Meldungen über die Person ohne Melder (sonst verrät die Auskunft, wer gemeldet hat).
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    gemeldet: (await c.query(`SELECT gemeldet_id AS "gemeldetId", quelle, inhalt_id AS "inhaltId", grund, text, status, erstellt FROM meldungen WHERE melder_id = $1 ORDER BY erstellt`, [id])).rows,
    ueberMich: (await c.query(`SELECT quelle, inhalt_id AS "inhaltId", grund, status, erstellt FROM meldungen WHERE gemeldet_id = $1 ORDER BY erstellt`, [id])).rows,
  })),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM meldungen LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/moderation/gruende", oeffentlich: true,
      handler: async () => ({ gruende: ctx.config.gruende }),
    },
    {
      // Jede angemeldete Person darf melden; geprüft wird hier statt über ein Recht.
      methode: "POST", pfad: "/api/moderation/meldung", oeffentlich: true,
      body: z.object({
        gemeldetId: z.uuid(),
        grund: z.string().regex(GRUND),
        quelle: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/).optional(),
        inhaltId: z.uuid().optional(),
        text: z.string().trim().max(2000).default(""),
      }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        if (!ctx.config.gruende.includes(body.grund)) throw new HttpFehler("ungueltig", "Unbekannter Grund");
        if (body.gemeldetId === nutzer.id) throw new HttpFehler("ungueltig", "Sich selbst melden geht nicht");
        return db(ctx).tx(nutzer.id, async (c) => {
          // Sperrt parallele Meldungen derselben Person, damit die Tagesgrenze hält.
          await c.query("SELECT pg_advisory_xact_lock(hashtextextended('moderation.meldung:' || $1, 0))", [nutzer.id]);
          const n = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM meldungen WHERE melder_id = $1 AND erstellt > now() - interval '24 hours'", [nutzer.id]);
          if (n.rows[0]!.n >= ctx.config.meldungenProTag) throw new HttpFehler("zu_viele", "Zu viele Meldungen, bitte später wieder");
          const r = await c.query<{ id: string }>(
            `INSERT INTO meldungen (melder_id, gemeldet_id, quelle, inhalt_id, grund, text) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT DO NOTHING RETURNING id`,
            [nutzer.id, body.gemeldetId, body.quelle ?? null, body.inhaltId ?? null, body.grund, body.text]);
          // Doppelt gemeldet: gleiche Antwort, keine zweite Zeile.
          return new Antwort(202, { gemeldet: true, neu: r.rowCount === 1 });
        });
      },
    },
    {
      methode: "GET", pfad: "/api/moderation/meldungen", recht: BEARBEITEN,
      query: z.object({
        status: z.enum(["offen", "erledigt", "verworfen"]).default("offen"),
        gemeldet: z.uuid().optional(),
        vor: z.iso.datetime({ offset: true }).optional(),
      }).strict(),
      handler: async ({ query, nutzer }) => {
        const { rows } = await db(ctx).tx(nutzer!.id, (c) => c.query(
          `SELECT ${SPALTEN},
                  (SELECT count(DISTINCT m2.melder_id)::int FROM meldungen m2 WHERE m2.gemeldet_id = meldungen.gemeldet_id AND m2.status = 'offen') AS "offenGegenPerson"
             FROM meldungen
            WHERE status = $1 AND ($2::uuid IS NULL OR gemeldet_id = $2) AND ($3::timestamptz IS NULL OR erstellt < $3)
            ORDER BY erstellt DESC LIMIT 100`,
          [query.status, query.gemeldet ?? null, query.vor ?? null]));
        return { meldungen: rows };
      },
    },
    {
      methode: "POST", pfad: "/api/moderation/meldungen/:id/abschliessen", recht: BEARBEITEN,
      body: z.object({ status: z.enum(["erledigt", "verworfen"]), notiz: z.string().trim().max(2000).optional() }).strict(),
      handler: async ({ params, body, nutzer, log }) => {
        const id = z.uuid().safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Meldung nicht gefunden");
        const r = await db(ctx).tx(nutzer!.id, (c) => c.query(
          `UPDATE meldungen SET status = $2, notiz = $3, bearbeitet_von = $4, bearbeitet = now() WHERE id = $1 AND status = 'offen' RETURNING ${SPALTEN}`,
          [id.data, body.status, body.notiz ?? null, nutzer!.id]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Keine offene Meldung mit dieser ID");
        // Mit k07 ins Audit-Log.
        log("info", "moderation.bearbeiten: Meldung abgeschlossen", { meldung: id.data, von: nutzer!.id, status: body.status });
        return r.rows[0];
      },
    },
  ],
});
