import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { PoolClient } from "pg";
import { Antwort, defineModul, HttpFehler, type Baustein, type Bausteine, type ModulKontext } from "@mylib/kernel";
import { terminIcs } from "./ics";
import { parseOeffnung, slotsAus, zeitzoneGueltig, type Oeffnung } from "./oeffnung";

/**
 * Modul `termine`: Terminbuchung mit Warteliste (A3, docs/kernel/module/termine.md).
 * Öffnungszeiten als RRULE-Text (rrule), Doppelbuchung verhindert eine EXCLUDE-Bedingung in Postgres,
 * Zeiten in UTC gespeichert, Anzeige in Europe/Vienna. Nur Mail, kein SMS.
 */

const ZEITZONE = "Europe/Vienna";
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const Ressource = z.object({
  id: z.string().regex(ID),
  name: z.string().trim().min(1).max(200),
  /** RRULE-Text je Eintrag: DTSTART;TZID=…, RRULE, DURATION (siehe oeffnung.ts). */
  oeffnung: z.array(z.string().max(1000).superRefine((t, ctx) => {
    try { parseOeffnung(t); } catch (e) { ctx.addIssue({ code: "custom", message: e instanceof Error ? e.message : "Öffnung kaputt" }); }
  })).min(1).max(20),
}).strict();

export const TermineConfig = z.object({
  /** Pflicht, kein Standard: die Slotlänge legt der Betrieb fest. */
  slotMinuten: z.number().int().min(5).max(1440),
  /** Wie lange ein Wartelisten-Angebot den Slot hält. */
  halteMinuten: z.number().int().min(1).max(10_080).default(60),
  /** So viele Stunden vor Beginn geht die Erinnerung mit Bestätigungs-Link raus. */
  erinnerungStunden: z.number().int().min(1).max(336).default(24),
  /** Gültigkeit des Storno-Links in Tagen (technischer Standard, kein Wert des Betriebs). */
  tokenTage: z.number().int().min(1).max(365).default(30),
  /** Für Links in Mails, z. B. https://praxis.example. Ohne: relative Pfade im Text (nur für Tests/Entwicklung). */
  basisUrl: z.url().optional(),
  /** Drosselung der öffentlichen Routen je IP (POST und GET slots/ressourcen). */
  rate: z.object({ max: z.number().int().min(1).max(10_000).default(60), fensterSek: z.number().int().min(1).max(86_400).default(600) }).strict().prefault({}),
  ressourcen: z.array(Ressource).min(1).max(100).refine((r) => new Set(r.map((x) => x.id)).size === r.length, "doppelte Ressourcen-ID"),
}).strict();
export type TermineConfig = z.output<typeof TermineConfig>;
type Ctx = ModulKontext<TermineConfig>;

const Zeit = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const MAX_FENSTER_TAGE = 62;
const AKTIV = "('bestaetigt','gehalten')";

const SlotsQuery = z.object({ ressource: z.string().regex(ID), von: Zeit, bis: Zeit }).strict()
  .refine((q) => !(q.von instanceof Date && q.bis instanceof Date) || (q.bis > q.von && q.bis.getTime() - q.von.getTime() <= MAX_FENSTER_TAGE * 86400_000), { message: `Fenster höchstens ${MAX_FENSTER_TAGE} Tage`, path: ["bis"] });

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("termine braucht eine Datenbank");
  return ctx.db;
}

/** Geparste Öffnungen je Ressource (die Config ist beim Start schon geprüft). */
const geparst = new WeakMap<object, Map<string, Oeffnung[]>>();
function ressource(ctx: Ctx, id: string): { id: string; name: string; oeffnung: Oeffnung[] } {
  const r = ctx.config.ressourcen.find((x) => x.id === id);
  if (!r) throw new HttpFehler("nicht_gefunden", "Ressource gibt es nicht");
  let m = geparst.get(ctx.config);
  if (!m) geparst.set(ctx.config, (m = new Map()));
  let o = m.get(id);
  if (!o) m.set(id, (o = r.oeffnung.map(parseOeffnung)));
  return { id: r.id, name: r.name, oeffnung: o };
}

/**
 * Freie Slots in EINER Abfrage: Öffnungen als tstzmultirange minus range_agg der aktiven Buchungen; ein Slot-Kandidat
 * (Raster ab Beginn der Öffnung) zählt, wenn er ganz im Rest liegt.
 */
async function freieSlots(ctx: Ctx, rid: string, von: Date, bis: Date): Promise<{ beginn: string; ende: string }[]> {
  const r = ressource(ctx, rid);
  const kandidaten = slotsAus(r.oeffnung, ctx.config.slotMinuten, von, bis);
  if (!kandidaten.length) return [];
  const { rows } = await db(ctx).tx(null, (c) => c.query<{ beginn: Date; ende: Date }>(
    `SELECT lower(s.r) AS beginn, upper(s.r) AS ende
       FROM unnest($1::timestamptz[], $2::timestamptz[]) AS k(v, e), LATERAL (SELECT tstzrange(k.v, k.e) AS r) s
      WHERE s.r <@ (
              (SELECT range_agg(tstzrange(o.v, o.e)) FROM unnest($1::timestamptz[], $2::timestamptz[]) AS o(v, e))
              - COALESCE((SELECT range_agg(zeitraum) FROM termin
                           WHERE ressource_id = $3 AND status IN ${AKTIV} AND zeitraum && tstzrange($4, $5)), '{}'::tstzmultirange))
      ORDER BY 1`,
    [kandidaten.map((k) => k.von.toISOString()), kandidaten.map((k) => k.bis.toISOString()), rid, von.toISOString(), bis.toISOString()]));
  return rows.map((x) => ({ beginn: x.beginn.toISOString(), ende: x.ende.toISOString() }));
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();
const TOKEN = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "Token hat 43 Zeichen (Base64url)");
const TokenBody = z.object({ token: TOKEN }).strict();
const Name = z.string().trim().min(1).max(200);
const Email = z.email().max(320).transform((e) => e.toLowerCase());
const Id = z.uuid();

type Zweck = "storno" | "angebot" | "bestaetigen";

function anzeige(d: Date): string {
  return new Intl.DateTimeFormat("de-AT", { dateStyle: "full", timeStyle: "short", timeZone: ZEITZONE }).format(d);
}

/** Neuer Einmal-Link. Der Klartext steht nur in der Mail-Outbox (für den Text), in `token` nur der Hash. */
async function neuerToken(c: PoolClient, terminId: string, zweck: Zweck, ablauf: Date): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await c.query("INSERT INTO token (token_hash, zweck, termin_id, ablauf) VALUES ($1, $2, $3, $4)", [sha256(token), zweck, terminId, ablauf]);
  return token;
}

/**
 * Verbraucht einen Einmal-Link in der Transaktion `c`: gültig, richtiger Zweck, nicht benutzt, nicht abgelaufen. Sonst
 * Audit `token_missbrauch` (Grund, nie der Token) und null. Der Aufrufer committet dann und antwortet 410.
 */
async function verbrauche(ctx: Ctx, c: PoolClient, token: string, zweck: Zweck): Promise<string | null> {
  const hash = sha256(token);
  const r = await c.query<{ termin_id: string }>(
    "UPDATE token SET benutzt_am = now() WHERE token_hash = $1 AND zweck = $2 AND benutzt_am IS NULL AND ablauf > now() RETURNING termin_id", [hash, zweck]);
  if (r.rows[0]) return r.rows[0].termin_id;
  const t = (await c.query<{ zweck: string; benutzt_am: Date | null; termin_id: string; abgelaufen: boolean }>(
    "SELECT zweck, benutzt_am, termin_id, ablauf <= now() AS abgelaufen FROM token WHERE token_hash = $1", [hash])).rows[0];
  const grund = !t ? "unbekannt" : t.zweck !== zweck ? "falscher_zweck" : t.benutzt_am ? "schon_benutzt" : "abgelaufen";
  await ctx.audit.log(c, { aktion: "token_missbrauch", ...(t ? { ziel: t.termin_id } : {}), details: { zweck, grund } });
  return null;
}

const weg = (requestId: string) => new Antwort(410, { fehler: { code: "token_ungueltig", nachricht: "Der Link ist ungültig, abgelaufen oder schon benutzt.", requestId } });

function link(ctx: Ctx, pfad: string, token: string): string {
  return `${ctx.config.basisUrl?.replace(/\/+$/, "") ?? ""}${pfad}?token=${token}`;
}

interface TerminZeile { id: string; ressource_id: string; beginn: Date; ende: Date; name: string; email: string }
const TERMIN_SPALTEN = "id, ressource_id, lower(zeitraum) AS beginn, upper(zeitraum) AS ende, name, email";

const MailDaten = z.object({
  terminId: Id, ressource: z.string(), name: z.string(), beginn: z.iso.datetime(), ende: z.iso.datetime(), token: TOKEN, basis: z.string(),
}).strict();
type MailDaten = z.output<typeof MailDaten>;

/** Mail in die Outbox legen; `daten` enthält den Token, damit der Text den Link tragen kann. */
async function mailSenden(ctx: Ctx, c: PoolClient, vorlage: "buchung" | "angebot" | "erinnerung", t: TerminZeile, token: string, schluessel: string): Promise<void> {
  const pfad = { buchung: "/termine/storno", angebot: "/termine/angebot", erinnerung: "/termine/bestaetigen" }[vorlage];
  const daten: MailDaten = {
    terminId: t.id, ressource: ressource(ctx, t.ressource_id).name, name: t.name,
    beginn: t.beginn.toISOString(), ende: t.ende.toISOString(), token, basis: link(ctx, pfad, token),
  };
  await ctx.mail.senden(c, vorlage, t.email, daten, { schluessel });
}

/** Ältester passender Wartelisten-Eintrag bekommt den freien Slot gehalten und eine Mail mit Angebots-Link. */
async function bieteAn(ctx: Ctx, c: PoolClient, rid: string, beginn: Date, ende: Date): Promise<boolean> {
  if (beginn <= new Date()) return false;
  const w = (await c.query<{ id: string; name: string; email: string; nutzer_id: string | null }>(
    `SELECT id, name, email, nutzer_id FROM warteliste
      WHERE ressource_id = $1 AND status = 'wartend' AND wunsch @> tstzrange($2, $3)
      ORDER BY erstellt, id LIMIT 1 FOR UPDATE SKIP LOCKED`, [rid, beginn, ende])).rows[0];
  if (!w) return false;
  const bis = new Date(Date.now() + ctx.config.halteMinuten * 60_000);
  let id: string;
  try {
    // Savepoint: ist der Slot inzwischen anders vergeben, bleibt der Rest der Transaktion gültig.
    await c.query("SAVEPOINT halten");
    id = (await c.query<{ id: string }>(
      `INSERT INTO termin (ressource_id, zeitraum, status, gehalten_bis, name, email, nutzer_id)
       VALUES ($1, tstzrange($2, $3), 'gehalten', $4, $5, $6, $7) RETURNING id`, [rid, beginn, ende, bis, w.name, w.email, w.nutzer_id])).rows[0]!.id;
    await c.query("RELEASE SAVEPOINT halten");
  } catch (e) {
    if ((e as { code?: string }).code !== "23P01") throw e;
    await c.query("ROLLBACK TO SAVEPOINT halten");
    return false;
  }
  await c.query("UPDATE warteliste SET status = 'angeboten', angebot_termin_id = $2 WHERE id = $1", [w.id, id]);
  const token = await neuerToken(c, id, "angebot", bis);
  await mailSenden(ctx, c, "angebot", { id, ressource_id: rid, beginn, ende, name: w.name, email: w.email }, token, `angebot-${id}`);
  return true;
}

function linkBaustein(b: Bausteine, href: string, label: string, hinweis: string): Baustein[] {
  // Mit https-Basis ein Knopf; ohne (Entwicklung) der Pfad als Text
  return /^https:\/\/|^http:\/\/localhost[:/]/.test(href) ? [b.knopf(href, label)] : [b.absatz(`${hinweis} ${href}`)];
}

export default defineModul({
  name: "termine",
  version: "0.1.0",
  zweck: "Terminbuchung mit Warteliste, Erinnerung und No-Show-Zähler.",
  status: "live",
  bedarf: { ramMb: 5, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: TermineConfig,
  rechte: ["termine.verwalten"],
  migrationen: join(__dirname, "../sql"),
  ui: { seiten: "./ui/seiten", admin: "./ui/admin", navigation: [{ label: "Termin buchen", pfad: "/termine" }] },
  daten: [
    { tabelle: "termin", personenbezug: ["name", "email", "nutzer_id"], zweck: "Terminbuchung", aufbewahrung: { tage: 365 } },
    { tabelle: "warteliste", personenbezug: ["name", "email", "nutzer_id"], zweck: "Warteliste für freiwerdende Termine", aufbewahrung: { tage: 365 } },
    { tabelle: "no_show", personenbezug: ["email"], zweck: "Zähler nicht wahrgenommener Termine", aufbewahrung: { tage: 365 } },
  ],
  // Art. 15: alles, was zur angemeldeten Person gespeichert ist (Buchungen und Wartelisten-Einträge mit nutzer_id).
  export: async (personId, ctx) => db(ctx).tx(null, async (c) => ({
    termine: (await c.query("SELECT id, ressource_id, lower(zeitraum) AS beginn, upper(zeitraum) AS ende, status, name, email, erstellt FROM termin WHERE nutzer_id = $1 ORDER BY lower(zeitraum)", [personId])).rows,
    warteliste: (await c.query("SELECT id, ressource_id, lower(wunsch) AS von, upper(wunsch) AS bis, status, name, email, erstellt FROM warteliste WHERE nutzer_id = $1 ORDER BY erstellt", [personId])).rows,
    noShow: (await c.query("SELECT n.email, n.anzahl FROM no_show n WHERE n.email IN (SELECT lower(email) FROM termin WHERE nutzer_id = $1)", [personId])).rows,
  })),
  // Art. 17: Buchungen (Tokens gehen per CASCADE mit), Wartelisten-Einträge und der No-Show-Zähler der Adressen. Wiederholbar.
  loeschen: async (personId, ctx) => {
    await db(ctx).tx(null, async (c) => {
      await c.query("DELETE FROM no_show WHERE email IN (SELECT lower(email) FROM termin WHERE nutzer_id = $1)", [personId]);
      await c.query("DELETE FROM termin WHERE nutzer_id = $1", [personId]);
      await c.query("DELETE FROM warteliste WHERE nutzer_id = $1", [personId]);
    });
  },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM termin LIMIT 1")); },
  mails: {
    buchung: {
      daten: MailDaten,
      sensibel: true,
      erstelle: (d: MailDaten, ctx) => {
        const b = ctx.mail.bausteine;
        const beginn = new Date(d.beginn);
        return {
          betreff: `Dein Termin am ${anzeige(beginn)}`,
          ...ctx.mail.layout({
            titel: "Dein Termin",
            vorschau: anzeige(beginn),
            grund: "Du bekommst diese Mail, weil du einen Termin gebucht hast.",
            inhalt: [
              b.absatz(`Hallo ${d.name}, dein Termin ist bestätigt. Die Einladung hängt als .ics an.`),
              b.fakten([["Wo", d.ressource], ["Wann", anzeige(beginn)]]),
              ...linkBaustein(b, d.basis, "Termin stornieren", "Du kannst den Termin hier stornieren (einmaliger Link):"),
            ],
          }),
          anhaenge: [{ name: "termin.ics", typ: "text/calendar", inhalt: terminIcs({ id: d.terminId, titel: d.ressource, beginn, ende: new Date(d.ende) }) }],
        };
      },
    },
    angebot: {
      daten: MailDaten,
      sensibel: true,
      erstelle: (d: MailDaten, ctx) => {
        const b = ctx.mail.bausteine;
        const beginn = new Date(d.beginn);
        return {
          betreff: `Ein Termin ist frei geworden: ${anzeige(beginn)}`,
          ...ctx.mail.layout({
            titel: "Ein Termin ist frei",
            vorschau: anzeige(beginn),
            grund: "Du bekommst diese Mail, weil du auf der Warteliste stehst.",
            inhalt: [
              b.absatz(`Hallo ${d.name}, ein Termin ist frei geworden und wird kurz für dich gehalten.`),
              b.fakten([["Wo", d.ressource], ["Wann", anzeige(beginn)]]),
              ...linkBaustein(b, d.basis, "Termin annehmen", "Hier annehmen (einmaliger Link, die Reservierung läuft bald ab):"),
            ],
          }),
        };
      },
    },
    erinnerung: {
      daten: MailDaten,
      sensibel: true,
      erstelle: (d: MailDaten, ctx) => {
        const b = ctx.mail.bausteine;
        const beginn = new Date(d.beginn);
        return {
          betreff: `Erinnerung: Termin am ${anzeige(beginn)}`,
          ...ctx.mail.layout({
            titel: "Erinnerung an deinen Termin",
            vorschau: anzeige(beginn),
            grund: "Du bekommst diese Mail, weil du einen Termin gebucht hast.",
            inhalt: [
              b.absatz(`Hallo ${d.name}, bald ist dein Termin. Bitte bestätige, dass du kommst.`),
              b.fakten([["Wo", d.ressource], ["Wann", anzeige(beginn)]]),
              ...linkBaustein(b, d.basis, "Ich komme", "Hier bestätigen (einmaliger Link):"),
            ],
          }),
        };
      },
    },
  },
  jobs: {
    // Jede Minute: abgelaufene Haltezeiten freigeben, dann geht der Slot an den nächsten Eintrag der Warteliste.
    "halten-ablauf": {
      cron: "* * * * *", policy: "singleton",
      handler: async (_d, ctx) => {
        await db(ctx as Ctx).tx(null, async (c) => {
          const { rows } = await c.query<{ id: string; ressource_id: string; beginn: Date; ende: Date }>(
            `SELECT id, ressource_id, lower(zeitraum) AS beginn, upper(zeitraum) AS ende FROM termin
              WHERE status = 'gehalten' AND gehalten_bis < now() ORDER BY gehalten_bis LIMIT 200 FOR UPDATE SKIP LOCKED`);
          for (const r of rows) {
            await c.query("UPDATE termin SET status = 'abgelaufen' WHERE id = $1", [r.id]);
            await c.query("UPDATE warteliste SET status = 'abgelaufen' WHERE angebot_termin_id = $1 AND status = 'angeboten'", [r.id]);
            await bieteAn(ctx as Ctx, c, r.ressource_id, r.beginn, r.ende);
          }
        });
      },
    },
    // Jede Minute: Termine in den nächsten erinnerungStunden, genau eine Erinnerung je Termin (erinnert_am im selben UPDATE).
    erinnerung: {
      cron: "* * * * *", policy: "singleton",
      handler: async (_d, c0) => {
        const ctx = c0 as Ctx;
        await db(ctx).tx(null, async (c) => {
          const { rows } = await c.query<TerminZeile>(
            `SELECT ${TERMIN_SPALTEN} FROM termin
              WHERE status = 'bestaetigt' AND erinnert_am IS NULL
                AND lower(zeitraum) > now() AND lower(zeitraum) <= now() + make_interval(hours => $1)
              ORDER BY lower(zeitraum) LIMIT 200 FOR UPDATE SKIP LOCKED`, [ctx.config.erinnerungStunden]);
          for (const t of rows) {
            await c.query("UPDATE termin SET erinnert_am = now() WHERE id = $1", [t.id]);
            const token = await neuerToken(c, t.id, "bestaetigen", t.beginn);
            await mailSenden(ctx, c, "erinnerung", t, token, `erinnerung-${t.id}`);
          }
        });
      },
    },
  },
  routen: (ctx) => {
    const rate = ctx.config.rate;
    return [
    {
      methode: "GET", pfad: "/api/termine/slots", oeffentlich: true, rate, query: SlotsQuery,
      handler: async ({ query }) => freieSlots(ctx, query.ressource, query.von, query.bis),
    },
    {
      // Für das Buchungsformular: nur Namen, keine DB, keine Personendaten.
      methode: "GET", pfad: "/api/termine/ressourcen", oeffentlich: true, rate,
      handler: async () => ctx.config.ressourcen.map((r) => ({ id: r.id, name: r.name })),
    },
    {
      // Liste für die Verwaltung (Anwesenheit braucht die Termin-ID). `noShow` = Zähler der Adresse.
      methode: "GET", pfad: "/api/termine/verwaltung", recht: "termine.verwalten", query: SlotsQuery,
      handler: async ({ query }) => {
        ressource(ctx, query.ressource);
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string; ressource_id: string; beginn: Date; ende: Date; status: string; name: string; email: string; bestaetigt: boolean; anzahl: number | null }>(
          `SELECT t.id, t.ressource_id, lower(t.zeitraum) AS beginn, upper(t.zeitraum) AS ende, t.status, t.name, t.email,
                  t.teilnahme_bestaetigt IS NOT NULL AS bestaetigt, n.anzahl
             FROM termin t LEFT JOIN no_show n ON n.email = lower(t.email)
            WHERE t.ressource_id = $1 AND t.zeitraum && tstzrange($2, $3)
            ORDER BY lower(t.zeitraum), t.id`, [query.ressource, query.von, query.bis]));
        return rows.map((r) => ({
          id: r.id, ressourceId: r.ressource_id, beginn: r.beginn.toISOString(), ende: r.ende.toISOString(), status: r.status,
          name: r.name, email: r.email, teilnahmeBestaetigt: r.bestaetigt, noShow: r.anzahl ?? 0,
        }));
      },
    },
    {
      methode: "POST", pfad: "/api/termine/buchung", oeffentlich: true, rate,
      body: z.object({ ressourceId: z.string().regex(ID), beginn: Zeit, name: Name, email: Email }).strict(),
      handler: async ({ nutzer, body: b }) => {
        const r = ressource(ctx, b.ressourceId);
        const ende = new Date(b.beginn.getTime() + ctx.config.slotMinuten * 60_000);
        if (b.beginn <= new Date()) throw new HttpFehler("ungueltig", "Der Termin liegt in der Vergangenheit");
        if (!slotsAus(r.oeffnung, ctx.config.slotMinuten, b.beginn, ende).some((s) => s.von.getTime() === b.beginn.getTime())) {
          throw new HttpFehler("ungueltig", "Zu dieser Zeit gibt es keinen Termin");
        }
        try {
          const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
            const i = (await c.query<{ id: string }>(
              `INSERT INTO termin (ressource_id, zeitraum, status, name, email, nutzer_id) VALUES ($1, tstzrange($2, $3), 'bestaetigt', $4, $5, $6) RETURNING id`,
              [r.id, b.beginn, ende, b.name, b.email, nutzer?.id ?? null])).rows[0]!.id;
            const token = await neuerToken(c, i, "storno", new Date(Date.now() + ctx.config.tokenTage * 86400_000));
            await mailSenden(ctx, c, "buchung", { id: i, ressource_id: r.id, beginn: b.beginn, ende, name: b.name, email: b.email }, token, `buchung-${i}`);
            return i;
          });
          return new Antwort(201, { id });
        } catch (e) {
          // Zwei gleichzeitige Buchungen: die EXCLUDE-Bedingung lässt genau eine durch.
          if ((e as { code?: string }).code === "23P01") throw new HttpFehler("konflikt", "Der Termin ist schon vergeben");
          throw e;
        }
      },
    },
    {
      methode: "POST", pfad: "/api/termine/warteliste", oeffentlich: true, rate,
      body: z.object({ ressourceId: z.string().regex(ID), von: Zeit, bis: Zeit, name: Name, email: Email }).strict()
        .refine((w) => !(w.von instanceof Date && w.bis instanceof Date) || (w.bis > w.von && w.bis.getTime() - w.von.getTime() <= 366 * 86400_000), { message: "bis liegt vor von oder das Fenster ist länger als ein Jahr", path: ["bis"] }),
      handler: async ({ nutzer, body: b }) => {
        ressource(ctx, b.ressourceId);
        const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => (await c.query<{ id: string }>(
          "INSERT INTO warteliste (ressource_id, wunsch, name, email, nutzer_id) VALUES ($1, tstzrange($2, $3), $4, $5, $6) RETURNING id",
          [b.ressourceId, b.von, b.bis, b.name, b.email, nutzer?.id ?? null])).rows[0]!.id);
        return new Antwort(201, { id });
      },
    },
    {
      // Storno per Link aus der Buchungsmail: Slot frei, der älteste passende Wartelisten-Eintrag bekommt ihn gehalten.
      methode: "POST", pfad: "/api/termine/storno", oeffentlich: true, rate, body: TokenBody,
      handler: async ({ body, requestId }) => {
        const ok = await db(ctx).tx(null, async (c) => {
          const id = await verbrauche(ctx, c, body.token, "storno");
          if (!id) return false;
          const t = (await c.query<{ ressource_id: string; beginn: Date; ende: Date }>(
            `UPDATE termin SET status = 'storniert' WHERE id = $1 AND status IN ${AKTIV}
             RETURNING ressource_id, lower(zeitraum) AS beginn, upper(zeitraum) AS ende`, [id])).rows[0];
          // Termin schon storniert/abgehalten: nichts tun, der Token bleibt unverbraucht (Rollback)
          if (!t) throw new HttpFehler("konflikt", "Der Termin lässt sich nicht mehr stornieren");
          await bieteAn(ctx, c, t.ressource_id, t.beginn, t.ende);
          return true;
        });
        return ok ? { ok: true } : weg(requestId);
      },
    },
    {
      methode: "POST", pfad: "/api/termine/angebot", oeffentlich: true, rate, body: TokenBody,
      handler: async ({ body, requestId }) => {
        const ok = await db(ctx).tx(null, async (c) => {
          const id = await verbrauche(ctx, c, body.token, "angebot");
          if (!id) return false;
          const t = (await c.query<TerminZeile>(
            `UPDATE termin SET status = 'bestaetigt', gehalten_bis = NULL WHERE id = $1 AND status = 'gehalten' AND gehalten_bis > now()
             RETURNING ${TERMIN_SPALTEN}`, [id])).rows[0];
          if (!t) throw new HttpFehler("konflikt", "Das Angebot ist abgelaufen");
          await c.query("UPDATE warteliste SET status = 'angenommen' WHERE angebot_termin_id = $1", [id]);
          const storno = await neuerToken(c, id, "storno", new Date(Date.now() + ctx.config.tokenTage * 86400_000));
          await mailSenden(ctx, c, "buchung", t, storno, `buchung-${id}`);
          return true;
        });
        return ok ? { ok: true } : weg(requestId);
      },
    },
    {
      // Link aus der Erinnerung: die Person bestätigt, dass sie kommt.
      methode: "POST", pfad: "/api/termine/bestaetigen", oeffentlich: true, rate, body: TokenBody,
      handler: async ({ body, requestId }) => {
        const ok = await db(ctx).tx(null, async (c) => {
          const id = await verbrauche(ctx, c, body.token, "bestaetigen");
          if (!id) return false;
          const r = await c.query("UPDATE termin SET teilnahme_bestaetigt = now() WHERE id = $1 AND status = 'bestaetigt'", [id]);
          if (!r.rowCount) throw new HttpFehler("konflikt", "Der Termin ist nicht mehr aktiv");
          return true;
        });
        return ok ? { ok: true } : weg(requestId);
      },
    },
    {
      // Nach dem Termin: erschienen oder nicht. Nicht erschienen zählt hoch (je E-Mail, klein geschrieben).
      methode: "POST", pfad: "/api/termine/:id/anwesenheit", recht: "termine.verwalten",
      body: z.object({ erschienen: z.boolean() }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const id = Id.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Termin gibt es nicht");
        await db(ctx).tx(nutzer!.id, async (c) => {
          const t = (await c.query<{ status: string; email: string }>("SELECT status, email FROM termin WHERE id = $1 FOR UPDATE", [id.data])).rows[0];
          if (!t) throw new HttpFehler("nicht_gefunden", "Termin gibt es nicht");
          if (t.status !== "bestaetigt") throw new HttpFehler("konflikt", "Der Termin ist nicht bestätigt");
          await c.query("UPDATE termin SET status = $2 WHERE id = $1", [id.data, body.erschienen ? "erschienen" : "nicht_erschienen"]);
          if (!body.erschienen) {
            await c.query(
              "INSERT INTO no_show (email, anzahl) VALUES ($1, 1) ON CONFLICT (email) DO UPDATE SET anzahl = no_show.anzahl + 1, zuletzt = now()", [t.email.toLowerCase()]);
          }
        });
      },
    },
    ];
  },
});
