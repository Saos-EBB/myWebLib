import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { PoolClient } from "pg";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { icalKalender } from "./ical";

/**
 * Modul `kalender`: Termine, Erinnerungen, iCal und CalDAV-Sync (docs/kernel/module/kalender.md).
 * Schritt 1: Manifest, Termine (CRUD für den eigenen Kalender), iCal-Abo per geheimem Link.
 * Schritt 2: Erinnerungen per Cron, genau einmal, Tage nach Ortszeit (Sommerzeit).
 * CalDAV (Schritt 3) und der Port für auftraege (Schritt 4, Ports nicht entschieden) fehlen noch.
 */

/** Abstand vor dem Beginn. `tage` zählt Kalendertage in der Zeitzone (über die Zeitumstellung gleiche Uhrzeit), `minuten` absolut. */
const Abstand = z.object({ tage: z.number().int().min(0).max(60).default(0), minuten: z.number().int().min(0).max(24 * 60).default(0) }).strict();

export const KalenderConfig = z.object({
  zeitzone: z.string().refine((tz) => { try { new Intl.DateTimeFormat("de", { timeZone: tz }); return true; } catch { return false; } }, "unbekannte Zeitzone")
    .default("Europe/Vienna"),
  /** Erinnerungen für Termine, die keine eigenen angeben. */
  erinnerungen: z.array(Abstand).max(5).default([{ tage: 0, minuten: 30 }]),
}).strict();
export type KalenderConfig = z.output<typeof KalenderConfig>;
type Ctx = ModulKontext<KalenderConfig>;

const Zeit = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const TerminEingabe = z.object({
  titel: z.string().trim().min(1).max(200),
  ort: z.string().max(500).default(""),
  beschreibung: z.string().max(5000).default(""),
  teilnehmer: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  /** Fehlt das Feld, gelten die Erinnerungen aus der Config; [] = keine. */
  erinnerungen: z.array(Abstand).max(5).optional(),
  beginn: Zeit,
  ende: Zeit,
}).strict().refine((t) => t.ende >= t.beginn, { message: "ende liegt vor beginn", path: ["ende"] });

interface Termin {
  readonly id: string;
  readonly titel: string;
  readonly ort: string;
  readonly beschreibung: string;
  readonly teilnehmer: string[];
  readonly erinnerungen: z.output<typeof Abstand>[];
  readonly beginn: Date;
  readonly ende: Date;
  readonly geaendert: Date;
}
const SPALTEN = "id, titel, ort, beschreibung, teilnehmer, erinnerungen, beginn, ende, geaendert";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const sha256 = (s: string) => createHash("sha256").update(s).digest();

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("kalender braucht eine Datenbank");
  return ctx.db;
}

function terminId(roh: string | undefined): string {
  const id = z.uuid().safeParse(roh);
  if (!id.success) throw new HttpFehler("nicht_gefunden", "Termin nicht gefunden");
  return id.data;
}

/**
 * Fällige Zeitpunkte neu setzen. Postgres rechnet `timestamptz - interval` mit Tagen als Kalendertagen in der
 * Sitzungs-Zeitzone: 1 Tag vor 10:00 nach der Umstellung ist wieder 10:00 (23 bzw. 25 Stunden), Minuten bleiben absolut.
 */
async function planeErinnerungen(c: PoolClient, ctx: Ctx, terminId: string): Promise<void> {
  await c.query("SELECT set_config('TimeZone', $1, true)", [ctx.config.zeitzone]);
  await c.query("DELETE FROM erinnerungen WHERE termin_id = $1", [terminId]);
  await c.query(
    `INSERT INTO erinnerungen (termin_id, faellig)
     SELECT t.id, t.beginn - make_interval(days => (a->>'tage')::int, mins => (a->>'minuten')::int)
       FROM termine t, jsonb_array_elements(t.erinnerungen) a WHERE t.id = $1
     ON CONFLICT DO NOTHING`, [terminId]);
}

async function loescheVon(personId: string, ctx: Ctx): Promise<void> {
  await db(ctx).tx(null, async (c) => {
    await c.query("DELETE FROM termine WHERE besitzer = $1", [personId]);
    await c.query("DELETE FROM ical_abos WHERE besitzer = $1", [personId]);
  });
}

export default defineModul({
  name: "kalender",
  version: "0.1.0",
  zweck: "Termine, Erinnerungen, iCal und CalDAV-Sync.",
  status: "in-arbeit",
  bedarf: { ramMb: 10, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: KalenderConfig,
  rechte: ["kalender.verwalten"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    sendet: {
      "kalender.termin_angelegt": z.object({ id: z.uuid(), besitzer: z.uuid(), beginn: z.string() }),
      "kalender.erinnerung": z.object({ termin: z.uuid(), besitzer: z.uuid(), titel: z.string(), beginn: z.string(), zeitzone: z.string() }),
    },
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        await loescheVon(z.object({ id: z.uuid() }).parse(daten).id, ctx);
      },
    },
  },
  jobs: {
    // Jede Minute. Markieren und Event in einer tx, mit SKIP LOCKED: zwei Läufe gleichzeitig schicken nichts doppelt.
    erinnern: {
      cron: "* * * * *",
      policy: "singleton",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, async (c) => {
          const { rows } = await c.query<{ termin_id: string; faellig: Date; besitzer: string; titel: string; beginn: Date }>(
            `SELECT e.termin_id, e.faellig, t.besitzer, t.titel, t.beginn
               FROM erinnerungen e JOIN termine t ON t.id = e.termin_id
              WHERE e.gesendet IS NULL AND e.faellig <= now()
              ORDER BY e.faellig LIMIT 500 FOR UPDATE OF e SKIP LOCKED`);
          for (const r of rows) {
            await c.query("UPDATE erinnerungen SET gesendet = now() WHERE termin_id = $1 AND faellig = $2", [r.termin_id, r.faellig]);
            // Lag der Server still und der Termin hat schon begonnen: nur abhaken, keine verspätete Erinnerung.
            if (r.beginn > new Date()) {
              await ctx.events.senden(c, "kalender.erinnerung", { termin: r.termin_id, besitzer: r.besitzer, titel: r.titel, beginn: r.beginn.toISOString(), zeitzone: ctx.config.zeitzone });
            }
          }
        });
      },
    },
  },
  daten: [
    { tabelle: "termine", personenbezug: ["besitzer", "teilnehmer", "titel", "ort", "beschreibung"], zweck: "Terminplanung", aufbewahrung: { tage: 365 } },
    { tabelle: "ical_abos", personenbezug: ["besitzer"], zweck: "Kalender-Abo in fremden Apps", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => db(ctx).tx(null, async (c) => ({
    termine: (await c.query<Termin>(`SELECT ${SPALTEN} FROM termine WHERE besitzer = $1 ORDER BY beginn`, [personId])).rows,
    icalAbo: (await c.query("SELECT erstellt FROM ical_abos WHERE besitzer = $1", [personId])).rows[0] ?? null,
  })),
  loeschen: loescheVon,
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM termine LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/kalender/termine", recht: "kalender.verwalten",
      query: z.object({ von: Zeit.optional(), bis: Zeit.optional() }).strict(),
      handler: async ({ nutzer, query }) => {
        const von = query.von ?? new Date(Date.now() - 31 * 86400_000);
        const bis = query.bis ?? new Date(von.getTime() + 400 * 86400_000);
        const { rows } = await db(ctx).tx(nutzer!.id, (c) => c.query<Termin>(
          // Überschneidung mit [von, bis): auch Termine, die vorher beginnen und hineinreichen.
          `SELECT ${SPALTEN} FROM termine WHERE besitzer = $1 AND beginn < $3 AND ende >= $2 ORDER BY beginn LIMIT 2000`,
          [nutzer!.id, von, bis]));
        return { termine: rows };
      },
    },
    {
      methode: "POST", pfad: "/api/kalender/termine", recht: "kalender.verwalten", body: TerminEingabe,
      handler: async ({ nutzer, body: t }) => {
        const id = await db(ctx).tx(nutzer!.id, async (c) => {
          const { rows } = await c.query<{ id: string }>(
            "INSERT INTO termine (besitzer, titel, ort, beschreibung, teilnehmer, erinnerungen, beginn, ende) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
            [nutzer!.id, t.titel, t.ort, t.beschreibung, t.teilnehmer, JSON.stringify(t.erinnerungen ?? ctx.config.erinnerungen), t.beginn, t.ende]);
          await planeErinnerungen(c, ctx, rows[0]!.id);
          await ctx.events.senden(c, "kalender.termin_angelegt", { id: rows[0]!.id, besitzer: nutzer!.id, beginn: t.beginn.toISOString() });
          return rows[0]!.id;
        });
        return new Antwort(201, { id });
      },
    },
    {
      methode: "PUT", pfad: "/api/kalender/termine/:id", recht: "kalender.verwalten", body: TerminEingabe,
      handler: async ({ nutzer, params, body: t }) => {
        const id = terminId(params.id);
        const gefunden = await db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query(
            `UPDATE termine SET titel = $3, ort = $4, beschreibung = $5, teilnehmer = $6, erinnerungen = $7, beginn = $8, ende = $9, geaendert = now()
             WHERE id = $1 AND besitzer = $2`,
            [id, nutzer!.id, t.titel, t.ort, t.beschreibung, t.teilnehmer, JSON.stringify(t.erinnerungen ?? ctx.config.erinnerungen), t.beginn, t.ende]);
          // Neue Zeit = neue Erinnerungen, auch wenn die alte schon raus war.
          if (r.rowCount) await planeErinnerungen(c, ctx, id);
          return r.rowCount === 1;
        });
        if (!gefunden) throw new HttpFehler("nicht_gefunden", "Termin nicht gefunden");
      },
    },
    {
      methode: "DELETE", pfad: "/api/kalender/termine/:id", recht: "kalender.verwalten",
      handler: async ({ nutzer, params }) => {
        const id = terminId(params.id);
        const r = await db(ctx).tx(nutzer!.id, (c) => c.query("DELETE FROM termine WHERE id = $1 AND besitzer = $2", [id, nutzer!.id]));
        if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Termin nicht gefunden");
      },
    },
    {
      // Neuer geheimer Link; ein alter wird damit ungültig. Der Token steht nur in dieser Antwort.
      methode: "POST", pfad: "/api/kalender/abo", recht: "kalender.verwalten",
      handler: async ({ nutzer }) => {
        const token = randomBytes(32).toString("base64url");
        await db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query<{ ersetzt: boolean }>(
            `INSERT INTO ical_abos (besitzer, token_hash) VALUES ($1, $2)
             ON CONFLICT (besitzer) DO UPDATE SET token_hash = EXCLUDED.token_hash, erstellt = now()
             RETURNING (xmax <> 0) AS ersetzt`, [nutzer!.id, sha256(token)]);
          // Ein geheimer Link gibt ohne Anmeldung Termine heraus: wer ihn wann erzeugt hat, gehört ins Audit (nie der Token).
          await ctx.audit.log(c, { aktion: r.rows[0]!.ersetzt ? "ical_abo_ersetzt" : "ical_abo_erstellt", ziel: nutzer!.id });
        });
        return new Antwort(201, { pfad: `/api/kalender/ics/${token}` });
      },
    },
    {
      methode: "DELETE", pfad: "/api/kalender/abo", recht: "kalender.verwalten",
      handler: async ({ nutzer }) => {
        await db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query("DELETE FROM ical_abos WHERE besitzer = $1", [nutzer!.id]);
          if (r.rowCount) await ctx.audit.log(c, { aktion: "ical_abo_widerrufen", ziel: nutzer!.id });
        });
      },
    },
    {
      // Kalender-Apps können sich nicht anmelden: der Token im Pfad ist die Anmeldung. Gedrosselt gegen Raten.
      methode: "GET", pfad: "/api/kalender/ics/:token", oeffentlich: true, rate: { max: 30, fensterSek: 60 },
      handler: async ({ params }) => {
        const token = params.token ?? "";
        if (!TOKEN.test(token)) throw new HttpFehler("nicht_gefunden", "Kalender nicht gefunden");
        const termine = await db(ctx).tx(null, async (c) => {
          const abo = await c.query<{ besitzer: string }>("SELECT besitzer FROM ical_abos WHERE token_hash = $1", [sha256(token)]);
          if (!abo.rows[0]) return null;
          return (await c.query<Termin>(
            `SELECT ${SPALTEN} FROM termine WHERE besitzer = $1 AND ende >= now() - interval '1 year' ORDER BY beginn LIMIT 5000`,
            [abo.rows[0].besitzer])).rows;
        });
        if (!termine) throw new HttpFehler("nicht_gefunden", "Kalender nicht gefunden");
        return new Antwort(200, Buffer.from(icalKalender("Kalender", termine)), {
          "Content-Type": "text/calendar; charset=utf-8",
          "Cache-Control": "private, no-cache",
          "Referrer-Policy": "no-referrer",
        });
      },
    },
  ],
});
