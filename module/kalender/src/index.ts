import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { PoolClient } from "pg";
import { Antwort, defineModul, HttpFehler, KernelStartFehler, type ModulKontext, type ModulManifest } from "@mylib/kernel";
import { caldavDelete, caldavPut, erfolgreich, type CaldavZugang } from "./caldav";
import { icalKalender } from "./ical";

/**
 * Modul `kalender`: Termine, Erinnerungen, iCal und CalDAV-Sync (docs/kernel/module/kalender.md).
 * Schritt 1: Manifest, Termine (CRUD für den eigenen Kalender), iCal-Abo per geheimem Link.
 * Schritt 2: Erinnerungen per Cron, genau einmal, Tage nach Ortszeit (Sommerzeit).
 * Schritt 3: CalDAV (nur App → Server, ein Zugang je Mandant, `fetch` statt tsdav). Schritt 4: Port `verfuegbar` für auftraege.
 */

/** Aufbewahrung nach dem Ende eines Termins, in Tagen. Gilt für `daten.aufbewahrung` und den Job `aufraeumen`. */
const AUFBEWAHRUNG_TAGE = 365;

/** `https:`; `http:` nur für den eigenen Rechner (Tests, lokaler Radicale). Keine Zugangsdaten in der Adresse. */
const CaldavUrl = z.string().max(500).refine((s) => {
  try {
    const u = new URL(s);
    if (u.username || u.password || u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch { return false; }
}, "https-Adresse nötig (http nur für localhost)");
const Caldav = z.object({
  url: CaldavUrl,
  /** Konten, deren Termine in den Kalender gespiegelt werden. */
  benutzer: z.array(z.uuid()).min(1).max(50),
}).strict();

/** Abstand vor dem Beginn. `tage` zählt Kalendertage in der Zeitzone (über die Zeitumstellung gleiche Uhrzeit), `minuten` absolut. */
const Abstand = z.object({ tage: z.number().int().min(0).max(60).default(0), minuten: z.number().int().min(0).max(24 * 60).default(0) }).strict();

export const KalenderConfig = z.object({
  zeitzone: z.string().refine((tz) => { try { new Intl.DateTimeFormat("de", { timeZone: tz }); return true; } catch { return false; } }, "unbekannte Zeitzone")
    .default("Europe/Vienna"),
  /** Erinnerungen für Termine, die keine eigenen angeben. */
  erinnerungen: z.array(Abstand).max(5).default([{ tage: 0, minuten: 30 }]),
  /** Termine in einen CalDAV-Kalender spiegeln (Nextcloud, Radicale, iCloud …). Zugang: CALDAV_BENUTZER, CALDAV_PASSWORT in der Umgebung. */
  caldav: Caldav.nullable().default(null),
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

export interface KalenderOptionen {
  /** Standard process.env. Gelesen werden nur CALDAV_BENUTZER und CALDAV_PASSWORT, und nur mit gesetztem `caldav`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** CalDAV wird per Config eingeschaltet; erst dann sind die Secrets Pflicht (sonst bräuchte jeder Mandant welche). */
function caldavZugang(ctx: Ctx, env: Readonly<Record<string, string | undefined>>): CaldavZugang | null {
  const c = ctx.config.caldav;
  if (!c) return null;
  const fehlt = ["CALDAV_BENUTZER", "CALDAV_PASSWORT"].filter((n) => !env[n]);
  if (fehlt.length) throw new KernelStartFehler([`Modul 'kalender': ${fehlt.join(", ")} fehlt in der Umgebung (caldav gesetzt)`]);
  return { url: c.url, benutzer: env.CALDAV_BENUTZER!, passwort: env.CALDAV_PASSWORT! };
}

const HOECHSTENS_JE_LAUF = 200;

/**
 * App → CalDAV. Netzwerk außerhalb der tx, gebucht wird danach kurz. PUT und DELETE sind idempotent: ein abgebrochener
 * Lauf wiederholt nur. Fehler (Status, Timeout) kommen ohne Titel/Teilnehmer/Adresse ins Log, der Rest des Laufs geht weiter.
 */
async function caldavSync(ctx: Ctx, z: CaldavZugang): Promise<void> {
  const benutzer = ctx.config.caldav!.benutzer;
  const warn = (status: number) => ctx.log("warn", `kalender: CalDAV ${status || "nicht erreichbar"}`);
  // `stand` kommt über ein JS-Date (Millisekunden); darum auch hier auf Millisekunden kürzen, sonst gilt jeder Termin als geändert.
  const neu = await db(ctx).tx(null, (c) => c.query<Termin & { besitzer: string }>(
    `SELECT t.id, t.besitzer, t.titel, t.ort, t.beschreibung, t.teilnehmer, t.erinnerungen, t.beginn, t.ende, t.geaendert
       FROM termine t LEFT JOIN caldav_objekte o ON o.termin_id = t.id
      WHERE t.besitzer = ANY($1::uuid[]) AND (o.termin_id IS NULL OR date_trunc('milliseconds', t.geaendert) > o.stand)
      ORDER BY t.geaendert LIMIT ${HOECHSTENS_JE_LAUF}`, [benutzer]));
  for (const t of neu.rows) {
    const name = `${t.id}.ics`;
    const r = await caldavPut(z, name, icalKalender("Kalender", [t]));
    if (!erfolgreich(r.status)) { warn(r.status); continue; }
    await db(ctx).tx(null, (c) => c.query(
      `INSERT INTO caldav_objekte (termin_id, besitzer, href, stand) VALUES ($1, $2, $3, $4)
       ON CONFLICT (termin_id) DO UPDATE SET besitzer = EXCLUDED.besitzer, href = EXCLUDED.href, stand = EXCLUDED.stand`,
      [t.id, t.besitzer, name, t.geaendert]));
  }
  // Kopien ohne Termin (gelöscht, aufgeräumt, Konto gelöscht) oder von Nutzern, die nicht mehr gespiegelt werden.
  const weg = await db(ctx).tx(null, (c) => c.query<{ termin_id: string; href: string }>(
    `SELECT o.termin_id, o.href FROM caldav_objekte o LEFT JOIN termine t ON t.id = o.termin_id
      WHERE t.id IS NULL OR NOT (o.besitzer = ANY($1::uuid[])) LIMIT ${HOECHSTENS_JE_LAUF}`, [benutzer]));
  for (const o of weg.rows) {
    const r = await caldavDelete(z, o.href);
    if (!erfolgreich(r.status) && r.status !== 404) { warn(r.status); continue; }
    await db(ctx).tx(null, (c) => c.query("DELETE FROM caldav_objekte WHERE termin_id = $1", [o.termin_id]));
  }
}

const Person = z.object({
  person: z.uuid(),
  von: z.iso.datetime({ offset: true }),
  bis: z.iso.datetime({ offset: true }),
}).strict().refine((e) => Date.parse(e.bis) > Date.parse(e.von), { message: "bis liegt nicht nach von", path: ["bis"] })
  .refine((e) => Date.parse(e.bis) - Date.parse(e.von) <= 62 * 86400_000, { message: "höchstens 62 Tage", path: ["bis"] });

export function kalenderModul(opt: KalenderOptionen = {}): ModulManifest<typeof KalenderConfig> {
  const env = opt.env ?? process.env;
  return defineModul({
  name: "kalender",
  version: "0.2.0",
  zweck: "Termine, Erinnerungen, iCal und CalDAV-Sync.",
  status: "live",
  bedarf: { ramMb: 11, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: KalenderConfig,
  rechte: ["kalender.verwalten"],
  migrationen: join(__dirname, "../sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Kalender", pfad: "/kalender", recht: "kalender.verwalten" }] },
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
  ports: {
    // Für auftraege: ist die Person im Zeitraum frei? Belegt = ein Termin [beginn, ende) überschneidet [von, bis); angrenzend ist frei.
    // Prüft keine Nutzerrechte (Port-Regel): der Aufrufer ist dafür verantwortlich.
    verfuegbar: {
      ein: Person,
      aus: z.object({ verfuegbar: z.boolean() }),
      fn: async (e: z.output<typeof Person>, ctx: Ctx) => {
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ belegt: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM termine WHERE besitzer = $1 AND beginn < $3 AND ende > $2) AS belegt", [e.person, new Date(e.von), new Date(e.bis)]));
        return { verfuegbar: !rows[0]!.belegt };
      },
    },
  },
  jobs: {
    // Täglich: Termine, die länger als die Aufbewahrung zurückliegen. Erinnerungen gehen per CASCADE mit, CalDAV-Kopien löscht `caldav-sync`.
    aufraeumen: {
      cron: "23 4 * * *",
      policy: "singleton",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, (c) => c.query("DELETE FROM termine WHERE ende < now() - make_interval(days => $1)", [AUFBEWAHRUNG_TAGE]));
      },
    },
    // Jede Minute; ohne `caldav` in der Config tut der Job nichts (Jobs sind im Manifest fest, die Config kennt erst der Kernel).
    "caldav-sync": {
      cron: "* * * * *",
      policy: "singleton",
      handler: async (_d, ctx) => {
        const z = caldavZugang(ctx, env);
        if (z) await caldavSync(ctx, z);
      },
    },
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
    { tabelle: "termine", personenbezug: ["besitzer", "teilnehmer", "titel", "ort", "beschreibung"], zweck: "Terminplanung", aufbewahrung: { tage: AUFBEWAHRUNG_TAGE } },
    { tabelle: "ical_abos", personenbezug: ["besitzer"], zweck: "Kalender-Abo in fremden Apps", aufbewahrung: "bis-loeschung" },
    { tabelle: "caldav_objekte", personenbezug: ["besitzer"], zweck: "Kopie im verbundenen CalDAV-Kalender löschen können", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => db(ctx).tx(null, async (c) => ({
    termine: (await c.query<Termin>(`SELECT ${SPALTEN} FROM termine WHERE besitzer = $1 ORDER BY beginn`, [personId])).rows,
    icalAbo: (await c.query("SELECT erstellt FROM ical_abos WHERE besitzer = $1", [personId])).rows[0] ?? null,
    caldavKopien: Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM caldav_objekte WHERE besitzer = $1", [personId])).rows[0]!.n),
  })),
  loeschen: loescheVon,
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM termine LIMIT 1")); },
  routen: (ctx) => {
    // Fehlende Secrets fallen beim Start auf, nicht erst bei der ersten Synchronisierung.
    caldavZugang(ctx, env);
    return [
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
        return { termine: rows, zeitzone: ctx.config.zeitzone };
      },
    },
    {
      methode: "GET", pfad: "/api/kalender/termine/:id", recht: "kalender.verwalten",
      handler: async ({ nutzer, params }) => {
        const id = terminId(params.id);
        const { rows } = await db(ctx).tx(nutzer!.id, (c) => c.query<Termin>(`SELECT ${SPALTEN} FROM termine WHERE id = $1 AND besitzer = $2`, [id, nutzer!.id]));
        if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Termin nicht gefunden");
        return rows[0];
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
      // Ob es einen Link gibt. Den Token selbst gibt es nie wieder (in der DB nur der Hash).
      methode: "GET", pfad: "/api/kalender/abo", recht: "kalender.verwalten",
      handler: async ({ nutzer }) => {
        const { rows } = await db(ctx).tx(nutzer!.id, (c) => c.query<{ erstellt: Date }>("SELECT erstellt FROM ical_abos WHERE besitzer = $1", [nutzer!.id]));
        return { aktiv: rows.length > 0, erstellt: rows[0]?.erstellt ?? null };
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
    ];
  },
  });
}

export default kalenderModul();
