import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { icalKalender } from "./ical";

/**
 * Modul `kalender`: Termine, Erinnerungen, iCal und CalDAV-Sync (docs/kernel/module/kalender.md).
 * Schritt 1: Manifest, Termine (CRUD für den eigenen Kalender), iCal-Abo per geheimem Link.
 * Erinnerungen (Schritt 2), CalDAV (Schritt 3) und der Port für auftraege (Schritt 4, Ports nicht entschieden) fehlen noch.
 */

type Ctx = ModulKontext<Record<string, never>>;

const Zeit = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const TerminEingabe = z.object({
  titel: z.string().trim().min(1).max(200),
  ort: z.string().max(500).default(""),
  beschreibung: z.string().max(5000).default(""),
  teilnehmer: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  beginn: Zeit,
  ende: Zeit,
}).strict().refine((t) => t.ende >= t.beginn, { message: "ende liegt vor beginn", path: ["ende"] });

interface Termin {
  readonly id: string;
  readonly titel: string;
  readonly ort: string;
  readonly beschreibung: string;
  readonly teilnehmer: string[];
  readonly beginn: Date;
  readonly ende: Date;
  readonly geaendert: Date;
}
const SPALTEN = "id, titel, ort, beschreibung, teilnehmer, beginn, ende, geaendert";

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
  braucht: [],
  rechte: ["kalender.verwalten"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    sendet: {
      "kalender.termin_angelegt": z.object({ id: z.uuid(), besitzer: z.uuid(), beginn: z.string() }),
    },
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        await loescheVon(z.object({ id: z.uuid() }).parse(daten).id, ctx);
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
            "INSERT INTO termine (besitzer, titel, ort, beschreibung, teilnehmer, beginn, ende) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
            [nutzer!.id, t.titel, t.ort, t.beschreibung, t.teilnehmer, t.beginn, t.ende]);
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
        const r = await db(ctx).tx(nutzer!.id, (c) => c.query(
          `UPDATE termine SET titel = $3, ort = $4, beschreibung = $5, teilnehmer = $6, beginn = $7, ende = $8, geaendert = now()
           WHERE id = $1 AND besitzer = $2`, [id, nutzer!.id, t.titel, t.ort, t.beschreibung, t.teilnehmer, t.beginn, t.ende]));
        if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Termin nicht gefunden");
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
        await db(ctx).tx(nutzer!.id, (c) => c.query(
          `INSERT INTO ical_abos (besitzer, token_hash) VALUES ($1, $2)
           ON CONFLICT (besitzer) DO UPDATE SET token_hash = EXCLUDED.token_hash, erstellt = now()`, [nutzer!.id, sha256(token)]));
        return new Antwort(201, { pfad: `/api/kalender/ics/${token}` });
      },
    },
    {
      methode: "DELETE", pfad: "/api/kalender/abo", recht: "kalender.verwalten",
      handler: async ({ nutzer }) => { await db(ctx).tx(nutzer!.id, (c) => c.query("DELETE FROM ical_abos WHERE besitzer = $1", [nutzer!.id])); },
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
