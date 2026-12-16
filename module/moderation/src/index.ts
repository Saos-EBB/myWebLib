import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { PoolClient } from "pg";
import { wortTreffer } from "./wortfilter";

/**
 * Modul `moderation` (Handoff docs/kernel/module/moderation.md): Meldungen (Schritt 1), Sperren und Auto-Sperre (Schritt 2).
 * Eine Sperre sperrt nicht das Konto (das gehört dem Kernel), sondern geht als Event `moderation.gesperrt` an Module wie chat.
 * Herkunft: skeletons/s4-community/backend/src/modules/core/moderation (Gründe aus ReportReason; Auto-Sperre nur auf Zeit
 * und nur nach verschiedenen Meldern aus auto-suspend.processor.ts).
 */

export const BEARBEITEN = "moderation.bearbeiten";
const GRUND = /^[a-z][a-z0-9_]{0,29}$/;

export const ModerationConfig = z.object({
  /** Wählbare Gründe beim Melden. */
  gruende: z.array(z.string().regex(GRUND)).min(1).default(["belaestigung", "spam", "fake", "sexuell", "gewalt", "sonstiges"]),
  /** Höchstens so viele Meldungen pro Person in 24 Stunden. */
  meldungenProTag: z.number().int().positive().default(20),
  /** Ab so vielen verschiedenen Meldern mit offener Meldung automatisch auf Zeit sperren. Ohne Angabe aus. */
  /** Wörter für `text_pruefen`. `null` = kein Filter (die Liste legt Saos fest, es gibt keine eingebaute). */
  wortliste: z.array(z.string().trim().min(2).max(40)).max(5000).nullable().default(null),
  autoSperre: z.object({ schwelle: z.number().int().min(2), stunden: z.number().int().positive().default(72) }).strict().optional(),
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
  await db(ctx).tx(null, async (c) => {
    await c.query("DELETE FROM meldungen WHERE melder_id = $1 OR gemeldet_id = $1", [id]);
    await c.query("DELETE FROM sperren WHERE user_id = $1", [id]);
  });
}

export const Gesperrt = z.object({ id: z.uuid(), bis: z.iso.datetime({ offset: true }).nullable(), automatisch: z.boolean() }).strict();
export const Entsperrt = z.object({ id: z.uuid() }).strict();
const AKTIV = "aufgehoben IS NULL AND (bis IS NULL OR bis > now())";
const SPERRE_SPALTEN = `id, user_id AS "userId", von, grund, bis, erstellt`;

/** Pro Person nur eine Sperr-Entscheidung gleichzeitig (zwei Meldungen, zwei Moderatoren). */
const sperrLock = (c: PoolClient, userId: string) => c.query("SELECT pg_advisory_xact_lock(hashtextextended('moderation.sperre:' || $1, 0))", [userId]);

async function sperren(ctx: ModulKontext<ModerationConfig>, c: PoolClient, userId: string, von: string | null, grund: string, stunden: number | undefined) {
  const r = await c.query<{ id: string; bis: Date | null }>(
    `INSERT INTO sperren (user_id, von, grund, bis) VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(hours => $4::int) END)
     RETURNING ${SPERRE_SPALTEN}`, [userId, von, grund, stunden ?? null]);
  const s = r.rows[0]!;
  // Bei der Auto-Sperre ist der Akteur der tx die meldende Person; `automatisch` hält fest, dass niemand entschieden hat.
  await ctx.audit.log(c, { aktion: "gesperrt", ziel: userId, grund, details: { bis: s.bis?.toISOString() ?? null, automatisch: von === null } });
  await ctx.events.senden(c, "moderation.gesperrt", { id: userId, bis: s.bis?.toISOString() ?? null, automatisch: von === null });
  return s;
}

interface NeueMeldung { melderId: string; gemeldetId: string; quelle: string | null; inhaltId: string | null; grund: string; text: string }

/**
 * Meldung anlegen (Route und Hörer chat.gemeldet, board.gemeldet): Tagesgrenze je Melder, doppelt offen = keine zweite Zeile,
 * danach Auto-Sperre. Läuft in der tx `c` des Aufrufers. "grenze": zu viele in 24 Stunden, nichts angelegt.
 */
async function melden(ctx: ModulKontext<ModerationConfig>, c: PoolClient, m: NeueMeldung): Promise<"neu" | "doppelt" | "grenze"> {
  // Sperrt parallele Meldungen derselben Person, damit die Tagesgrenze hält.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('moderation.meldung:' || $1, 0))", [m.melderId]);
  const n = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM meldungen WHERE melder_id = $1 AND erstellt > now() - interval '24 hours'", [m.melderId]);
  if (n.rows[0]!.n >= ctx.config.meldungenProTag) return "grenze";
  const r = await c.query<{ id: string }>(
    `INSERT INTO meldungen (melder_id, gemeldet_id, quelle, inhalt_id, grund, text) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT DO NOTHING RETURNING id`,
    [m.melderId, m.gemeldetId, m.quelle, m.inhaltId, m.grund, m.text]);
  // Auto-Sperre nur auf Zeit: Meldungen lassen sich mit Zweitkonten sammeln, endgültig entscheidet ein Mensch.
  const auto = ctx.config.autoSperre;
  if (r.rowCount === 1 && auto) {
    await sperrLock(c, m.gemeldetId);
    const s = await c.query<{ melder: number; aktiv: boolean }>(
      `SELECT (SELECT count(DISTINCT melder_id)::int FROM meldungen WHERE gemeldet_id = $1 AND status = 'offen') AS melder,
              EXISTS (SELECT 1 FROM sperren WHERE user_id = $1 AND ${AKTIV}) AS aktiv`, [m.gemeldetId]);
    if (!s.rows[0]!.aktiv && s.rows[0]!.melder >= auto.schwelle) {
      await sperren(ctx, c, m.gemeldetId, null, `Automatisch: ${s.rows[0]!.melder} verschiedene Personen haben gemeldet`, auto.stunden);
    }
  }
  return r.rowCount === 1 ? "neu" : "doppelt";
}

export default defineModul({
  name: "moderation",
  version: "0.1.0",
  zweck: "Meldungen, Strikes, Sperren, Wortfilter.",
  status: "live",
  bedarf: { ramMb: 12, cpuKerne: 0.2, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: ModerationConfig,
  rechte: [BEARBEITEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { admin: "./ui/admin" },
  events: {
    sendet: { "moderation.gesperrt": Gesperrt, "moderation.entsperrt": Entsperrt },
    hoert: {
      // Meldung aus dem Brett: gleiche Regeln wie die Route, aber still verworfen statt Fehler (unbekannter Grund,
      // Tagesgrenze, sich selbst). Doppelt zugestellt ergibt keine zweite Zeile (ON CONFLICT).
      "board.gemeldet": async (d, ctx) => {
        const m = z.object({ melderId: z.uuid(), gemeldetId: z.uuid(), beitragId: z.uuid(), antwortId: z.uuid().nullable(), grund: z.string().regex(GRUND), text: z.string().max(2000) }).parse(d);
        if (!ctx.config.gruende.includes(m.grund) || m.gemeldetId === m.melderId) return;
        await db(ctx).tx(m.melderId, (c) => melden(ctx, c, { melderId: m.melderId, gemeldetId: m.gemeldetId, quelle: "board", inhaltId: m.antwortId ?? m.beitragId, grund: m.grund, text: m.text }));
      },
      // Idempotent: ein zweites Mal löscht nichts mehr.
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
      // Meldung aus dem Chat: gleiche Logik wie die Route (Tagesgrenze, doppelt = eine Zeile, Auto-Sperre). Über der Grenze
      // wird die Meldung verworfen statt zu werfen (ein Wiederholen hülfe nicht). `inhalt_id` ist die Nachricht, `text` die Notiz der Meldenden.
      "chat.gemeldet": async (d, ctx) => {
        const g = z.object({ nachrichtId: z.uuid(), melderId: z.uuid(), gemeldetId: z.uuid(), grund: z.string().regex(GRUND), text: z.string().max(2000) }).parse(d);
        await db(ctx).tx(g.melderId, (c) => melden(ctx, c, { melderId: g.melderId, gemeldetId: g.gemeldetId, quelle: "chat", inhaltId: g.nachrichtId, grund: g.grund, text: g.text }));
      },
    },
  },
  // Für Module, die melden lassen (board): Gründe holen und wissen, dass moderation aktiv ist. Prüft keine Rechte.
  ports: {
    gruende: { ein: z.object({}).strict(), aus: z.object({ gruende: z.array(z.string()) }).strict(), fn: (_e, ctx) => ({ gruende: ctx.config.gruende }) },
    // Für Module mit Nutzertext (bewertungen): Treffer ja/nein, nie welches Wort. Ohne `wortliste` nie ein Treffer.
    text_pruefen: { ein: z.object({ text: z.string().max(5000) }).strict(), aus: z.object({ treffer: z.boolean() }).strict(), fn: (e, ctx) => ({ treffer: wortTreffer(e.text, ctx.config.wortliste) }) },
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
    { tabelle: "sperren", personenbezug: ["user_id", "von", "grund", "Zeitraum"], zweck: "Schutz der Community", aufbewahrung: "bis-loeschung" },
  ],
  // Eigene Meldungen vollständig; Meldungen über die Person ohne Melder (sonst verrät die Auskunft, wer gemeldet hat).
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    gemeldet: (await c.query(`SELECT gemeldet_id AS "gemeldetId", quelle, inhalt_id AS "inhaltId", grund, text, status, erstellt FROM meldungen WHERE melder_id = $1 ORDER BY erstellt`, [id])).rows,
    ueberMich: (await c.query(`SELECT quelle, inhalt_id AS "inhaltId", grund, status, erstellt FROM meldungen WHERE gemeldet_id = $1 ORDER BY erstellt`, [id])).rows,
    sperren: (await c.query(`SELECT grund, bis, erstellt, aufgehoben, von IS NULL AS automatisch FROM sperren WHERE user_id = $1 ORDER BY erstellt`, [id])).rows,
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
          const e = await melden(ctx, c, { melderId: nutzer.id, gemeldetId: body.gemeldetId, quelle: body.quelle ?? null, inhaltId: body.inhaltId ?? null, grund: body.grund, text: body.text });
          if (e === "grenze") throw new HttpFehler("zu_viele", "Zu viele Meldungen, bitte später wieder");
          // Doppelt gemeldet: gleiche Antwort, keine zweite Zeile. Ob gesperrt wurde, erfährt der Melder nicht.
          return new Antwort(202, { gemeldet: true, neu: e === "neu" });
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
      handler: async ({ params, body, nutzer }) => {
        const id = z.uuid().safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Meldung nicht gefunden");
        return db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query(
            `UPDATE meldungen SET status = $2, notiz = $3, bearbeitet_von = $4, bearbeitet = now() WHERE id = $1 AND status = 'offen' RETURNING ${SPALTEN}`,
            [id.data, body.status, body.notiz ?? null, nutzer!.id]);
          if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Keine offene Meldung mit dieser ID");
          await ctx.audit.log(c, { aktion: `meldung_${body.status}`, ziel: id.data, details: { gemeldet: r.rows[0].gemeldetId } });
          return r.rows[0];
        });
      },
    },
    {
      methode: "POST", pfad: "/api/moderation/sperre", recht: BEARBEITEN,
      body: z.object({ userId: z.uuid(), grund: z.string().trim().min(1).max(500), stunden: z.number().int().positive().max(24 * 365).optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        if (body.userId === nutzer!.id) throw new HttpFehler("ungueltig", "Sich selbst sperren geht nicht");
        const s = await db(ctx).tx(nutzer!.id, async (c) => {
          await sperrLock(c, body.userId);
          // Eine neue Sperre ersetzt die laufende (z. B. aus 72 h wird dauerhaft).
          await c.query(`UPDATE sperren SET aufgehoben = now(), aufgehoben_von = $2 WHERE user_id = $1 AND ${AKTIV}`, [body.userId, nutzer!.id]);
          return sperren(ctx, c, body.userId, nutzer!.id, body.grund, body.stunden);
        });
        return new Antwort(201, s);
      },
    },
    {
      methode: "POST", pfad: "/api/moderation/sperre/:userId/aufheben", recht: BEARBEITEN,
      body: z.object({ grund: z.string().trim().min(1).max(500) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const id = z.uuid().safeParse(params.userId);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Keine aktive Sperre");
        await db(ctx).tx(nutzer!.id, async (c) => {
          await sperrLock(c, id.data);
          const r = await c.query(`UPDATE sperren SET aufgehoben = now(), aufgehoben_von = $2 WHERE user_id = $1 AND ${AKTIV}`, [id.data, nutzer!.id]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Keine aktive Sperre");
          await ctx.events.senden(c, "moderation.entsperrt", { id: id.data });
          await ctx.audit.log(c, { aktion: "entsperrt", ziel: id.data, grund: body.grund });
        });
        return undefined;
      },
    },
    {
      methode: "GET", pfad: "/api/moderation/sperren", recht: BEARBEITEN,
      handler: async ({ nutzer }) => ({
        sperren: (await db(ctx).tx(nutzer!.id, (c) => c.query(`SELECT ${SPERRE_SPALTEN} FROM sperren WHERE ${AKTIV} ORDER BY erstellt DESC LIMIT 500`))).rows,
      }),
    },
  ],
});
