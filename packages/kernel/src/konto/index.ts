import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { ModuleDb } from "../db/module-db";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import { defineModul, type ModulKontext } from "../manifest";
import { cookieLoeschen, cookieSetzen, leseCookie, neuerToken, tokenHash } from "./cookie";
import { PasskeyConfig, passkeyRouten } from "./passkeys";
import { ADMIN_RECHT, adminRouten } from "./admin";
import { backupHash, neueBackupCodes, neuesSecret, otpauthUri, passenderSchritt } from "./totp";
import { dummyHash, hashePasswort, passwortGeleakt, pruefePasswort, PASSWORT_MAX, PASSWORT_MIN } from "./passwort";

/**
 * Konto (Handoff k05): der Kernel besitzt die Nutzer. Gebaut als Modul `konto` mit eigenem Schema und eigener Rolle,
 * damit es dieselben Wege nutzt wie jedes Modul (Migrator, ctx.db, Events `konto.*`). Der Kernel lädt es immer zuerst.
 */

export const KONTO = "konto";
/** Rolle mit allen Rechten aller aktiven Module. Legt nur /setup an (Schritt 2). */
export const OWNER = "owner";

export interface KontoOptionen {
  /** Umgebung des Kernels; gelesen wird nur SETUP_TOKEN. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Alle Rechte der aktiven Module (steht erst nach dem Laden fest). */
  readonly alleRechte: () => ReadonlySet<string>;
}

export const KontoConfig = z.object({
  /** Offene Registrierung. Aus: Konten legt nur der Owner an (Admin, Schritt 5). */
  registrierung: z.boolean().default(false),
  /** Rollen, die ein neu registriertes Konto bekommt (leer = keine). Die Rolle selbst legt der Owner an; unbekannte Rolle → Warnung, Konto ohne Rolle. */
  standardRollen: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  /** Neue Passwörter gegen Pwned Passwords prüfen (nur 5 Zeichen des SHA-1 gehen raus). */
  hibp: z.boolean().default(true),
  sitzungTage: z.number().int().min(1).max(90).default(14),
  /** Name in der Authenticator-App (otpauth issuer), z. B. die Marke des Mandanten. */
  aussteller: z.string().trim().min(1).max(60).default("Konto"),
  /** Ohne: Passkey-Routen antworten 404. */
  passkeys: PasskeyConfig.optional(),
  /** Login-Drossel je Browser-Adresse und Viertelstunde (anmelden, zweiter Faktor, Passkey). */
  anmeldungenProViertelstunde: z.number().int().min(1).max(10_000).default(10),
  /** Nur lokal über http: Cookie ohne Secure. */
  cookieUnsicher: z.boolean().default(false),
}).strict();
export type KontoConfig = z.output<typeof KontoConfig>;
type Ctx = ModulKontext<KontoConfig>;

const Email = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254));
const Passwort = z.string().min(PASSWORT_MIN, `mindestens ${PASSWORT_MIN} Zeichen`).max(PASSWORT_MAX);
const FALSCH = "E-Mail oder Passwort stimmt nicht";
export const REGISTRIERT = { nachricht: "Wenn die Adresse gültig ist, ist das Konto angelegt." } as const;

function db(ctx: Ctx): ModuleDb {
  if (!ctx.db) throw new HttpFehler("intern", "Kernel ohne DB gestartet");
  return ctx.db;
}

/** Wirft 400, wenn das Passwort in Leaks vorkommt. Dienst weg → durchlassen und loggen. */
export async function pruefeNeuesPasswort(ctx: Ctx, pw: string): Promise<void> {
  if (!ctx.config.hibp) return;
  const geleakt = await passwortGeleakt(pw);
  if (geleakt === null) ctx.log("warn", "Pwned Passwords nicht erreichbar, Passwort ungeprüft angenommen");
  if (geleakt) throw new HttpFehler("ungueltig", "Dieses Passwort steht in bekannten Datenlecks, bitte ein anderes wählen");
}

/** Legt eine Sitzung an und liefert den Set-Cookie-Header. */
export async function neueSitzung(ctx: Ctx, nutzerId: string): Promise<string> {
  const { token, hash } = neuerToken();
  const tage = ctx.config.sitzungTage;
  const r = await db(ctx).tx(nutzerId, (c) => c.query(
    `INSERT INTO sitzungen (token_hash, nutzer_id, ablauf)
     SELECT $1, id, now() + make_interval(days => $3) FROM nutzer WHERE id = $2 AND gesperrt IS NULL`, [hash, nutzerId, tage]));
  // Gesperrt: keine Sitzung, gleiche Meldung wie bei falschem Passwort.
  if (!r.rowCount) throw new HttpFehler("nicht_angemeldet", FALSCH);
  return cookieSetzen(token, tage * 86_400, ctx.config.cookieUnsicher);
}

/**
 * Für den Host: Session-Cookie → Nutzer mit Rechten aus seinen Rollen, oder null. Ohne DB immer null.
 * Rechte, die kein aktives Modul mehr hat, fallen weg; `owner` hat alle.
 */
export async function authentifiziere(ctx: Ctx, req: IncomingMessage, alleRechte: ReadonlySet<string>): Promise<Nutzer | null> {
  const token = leseCookie(req.headers.cookie);
  if (!token || !ctx.db) return null;
  const { rows } = await ctx.db.tx(null, (c) => c.query<{ id: string; owner: boolean; rechte: string[] }>(
    `SELECT s.nutzer_id AS id,
            coalesce(bool_or(nr.rolle = $2), false) AS owner,
            coalesce(array_agg(DISTINCT x.recht) FILTER (WHERE x.recht IS NOT NULL), '{}') AS rechte
       FROM sitzungen s
       JOIN nutzer n ON n.id = s.nutzer_id AND n.gesperrt IS NULL
       LEFT JOIN nutzer_rollen nr ON nr.nutzer_id = s.nutzer_id
       LEFT JOIN rollen r ON r.name = nr.rolle
       LEFT JOIN LATERAL unnest(r.rechte) AS x (recht) ON true
      WHERE s.token_hash = $1 AND s.ablauf > now()
      GROUP BY s.nutzer_id`, [tokenHash(token), OWNER]));
  const n = rows[0];
  if (!n) return null;
  return { id: n.id, rechte: n.owner ? new Set(alleRechte) : new Set(n.rechte.filter((r) => alleRechte.has(r))) };
}

function angemeldet(nutzer: Nutzer | null): Nutzer {
  if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return nutzer;
}

/** Ticket zwischen Passwort und zweitem Faktor: 5 Minuten, 5 Versuche. */
export const TICKET_MINUTEN = 5;
export const TICKET_VERSUCHE = 5;

/**
 * Prüft einen TOTP- oder Backup-Code. TOTP: der Schritt muss neuer sein als der zuletzt benutzte, gemerkt per
 * bedingtem UPDATE (zwei gleichzeitige Anfragen mit demselben Code: nur eine gewinnt). Backup: im selben UPDATE entfernt.
 */
export async function pruefeZweitenFaktor(c: PoolClient, nutzerId: string, code: string): Promise<boolean> {
  const { rows } = await c.query<{ secret: string }>("SELECT secret FROM totp WHERE nutzer_id = $1 AND bestaetigt IS NOT NULL", [nutzerId]);
  const secret = rows[0]?.secret;
  if (!secret) return false;
  const schritt = passenderSchritt(secret, code.trim());
  if (schritt !== null) {
    const r = await c.query("UPDATE totp SET letzter_schritt = $2 WHERE nutzer_id = $1 AND (letzter_schritt IS NULL OR letzter_schritt < $2)", [nutzerId, schritt]);
    return r.rowCount === 1;
  }
  const r = await c.query("UPDATE totp SET backup_codes = array_remove(backup_codes, $2) WHERE nutzer_id = $1 AND $2 = ANY (backup_codes)", [nutzerId, backupHash(code)]);
  return r.rowCount === 1;
}

/** Für dsgvo (Löschen bestätigen): true/false, null = Konto ohne Passwort (nur Passkey) oder unbekannt. */
export async function passwortStimmt(ctx: Ctx, nutzerId: string, pw: string): Promise<boolean | null> {
  const r = await db(ctx).tx(nutzerId, (c) => c.query<{ passwort: string | null }>("SELECT passwort FROM nutzer WHERE id = $1", [nutzerId]));
  const gespeichert = r.rows[0]?.passwort;
  if (!gespeichert) return null;
  return pruefePasswort(pw, gespeichert);
}

const sha = (v: string) => createHash("sha256").update(v).digest();
/** Vergleich über SHA-256 beider Werte: gleiche Länge, keine Zeit-Lücke (Reusable erster-owner-nur-mit-setup-token). */
export function setupTokenOk(gegeben: string | undefined, erwartet: string | undefined): boolean {
  if (!erwartet || !gegeben) return false;
  return timingSafeEqual(sha(gegeben), sha(erwartet));
}
/** Nach so vielen falschen Tokens bleibt /setup bis zum Neustart zu. Global statt pro IP: hinter Caddy ist die IP immer dieselbe. */
export const SETUP_MAX_FEHLVERSUCHE = 10;

export function kontoModul(opt: KontoOptionen) {
  let fehlversuche = 0;
  return defineModul({
  name: KONTO,
  version: "0.1.0",
  zweck: "Nutzer, Anmeldung und Sitzungen; gehört zum Kernel.",
  braucht: [],
  config: KontoConfig,
  rechte: [ADMIN_RECHT],
  migrationen: join(__dirname, "../../db/konto"),
  ui: {},
  events: {
    sendet: {
      "konto.angelegt": z.object({ id: z.uuid() }),
      "konto.geloescht": z.object({ id: z.uuid() }),
    },
  },
  jobs: {
    "sitzungen-aufraeumen": {
      cron: "17 3 * * *",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, async (c) => {
          await c.query("DELETE FROM sitzungen WHERE ablauf <= now()");
          await c.query("DELETE FROM anmelde_tickets WHERE ablauf <= now()");
          await c.query("DELETE FROM webauthn_challenges WHERE ablauf <= now()");
        });
      },
    },
  },
  daten: [
    { tabelle: "nutzer", personenbezug: ["email", "name", "passwort-hash"], zweck: "Anmeldung und Zuordnung aller Daten zum Konto", aufbewahrung: "bis-loeschung" },
    { tabelle: "nutzer_rollen", personenbezug: ["nutzer_id", "Rolle"], zweck: "Rechte im System", aufbewahrung: "bis-loeschung" },
    { tabelle: "totp", personenbezug: ["nutzer_id", "TOTP-Secret", "Backup-Code-Hashes"], zweck: "Zweiter Faktor bei der Anmeldung", aufbewahrung: "bis-loeschung" },
    { tabelle: "anmelde_tickets", personenbezug: ["nutzer_id"], zweck: "Anmeldung zwischen Passwort und zweitem Faktor", aufbewahrung: { tage: 1 } },
    { tabelle: "passkeys", personenbezug: ["nutzer_id", "öffentlicher Schlüssel", "Gerätename", "letzte Nutzung"], zweck: "Anmelden mit Passkey", aufbewahrung: "bis-loeschung" },
    { tabelle: "sitzungen", personenbezug: ["nutzer_id", "Anmeldezeit"], zweck: "Angemeldet bleiben", aufbewahrung: { tage: 90 } },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    nutzer: (await c.query("SELECT id, email, name, erstellt FROM nutzer WHERE id = $1", [id])).rows[0] ?? null,
    rollen: (await c.query("SELECT rolle FROM nutzer_rollen WHERE nutzer_id = $1 ORDER BY rolle", [id])).rows.map((r) => r.rolle as string),
    passkeys: (await c.query("SELECT name, erstellt, benutzt FROM passkeys WHERE nutzer_id = $1 ORDER BY erstellt", [id])).rows,
    zweiFaktor: (await c.query("SELECT bestaetigt FROM totp WHERE nutzer_id = $1", [id])).rows[0] ?? null,
    sitzungen: (await c.query("SELECT erstellt, ablauf FROM sitzungen WHERE nutzer_id = $1 ORDER BY erstellt", [id])).rows,
  })),
  loeschen: async (id, ctx) => {
    await db(ctx).tx(id, async (c) => {
      const r = await c.query("DELETE FROM nutzer WHERE id = $1", [id]);
      if (r.rowCount) await ctx.events.senden(c, "konto.geloescht", { id });
    });
  },
  // Ohne DB (Tests, Ablaufplan) gibt es nichts zu prüfen.
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM nutzer LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "POST", pfad: "/api/konto/anmelden", oeffentlich: true, rate: { max: ctx.config.anmeldungenProViertelstunde, fensterSek: 900 }, 
      body: z.object({ email: z.string().max(254), passwort: z.string().max(PASSWORT_MAX) }).strict(),
      handler: async ({ body }) => {
        const email = body.email.trim().toLowerCase();
        const { rows } = await db(ctx).tx(null, (c) =>
          c.query<{ id: string; passwort: string | null }>("SELECT id, passwort FROM nutzer WHERE email = $1", [email]));
        const n = rows[0];
        // Unbekannte Adresse rechnet auch einen Hash: gleiche Dauer, gleiche Meldung.
        const ok = await pruefePasswort(body.passwort, n?.passwort ?? await dummyHash());
        if (!n || !n.passwort || !ok) throw new HttpFehler("nicht_angemeldet", FALSCH);
        // Mit bestätigtem TOTP gibt es erst ein Ticket, die Sitzung nach dem zweiten Faktor.
        const { token, hash } = neuerToken();
        const zweiterFaktor = await db(ctx).tx(n.id, async (c) => {
          const t = await c.query("SELECT 1 FROM totp WHERE nutzer_id = $1 AND bestaetigt IS NOT NULL", [n.id]);
          if (!t.rowCount) return false;
          await c.query("DELETE FROM anmelde_tickets WHERE ablauf <= now()");
          await c.query("INSERT INTO anmelde_tickets (token_hash, nutzer_id, ablauf) VALUES ($1, $2, now() + make_interval(mins => $3))", [hash, n.id, TICKET_MINUTEN]);
          return true;
        });
        if (zweiterFaktor) return { zweiterFaktor: true, ticket: token };
        return new Antwort(200, { nutzer: { id: n.id } }, { "Set-Cookie": await neueSitzung(ctx, n.id) });
      },
    },
    {
      methode: "POST", pfad: "/api/konto/abmelden", oeffentlich: true,
      handler: async ({ req }) => {
        const token = leseCookie(req.headers.cookie);
        if (token && ctx.db) await ctx.db.tx(null, (c) => c.query("DELETE FROM sitzungen WHERE token_hash = $1", [tokenHash(token)]));
        return new Antwort(204, undefined, { "Set-Cookie": cookieLoeschen(ctx.config.cookieUnsicher) });
      },
    },
    {
      // Öffentlich, damit das Frontend ohne Login eine 401 bekommt statt 403; prüft selbst.
      methode: "GET", pfad: "/api/konto/ich", oeffentlich: true,
      handler: async ({ nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const { rows } = await db(ctx).tx(nutzer.id, (c) => c.query(
          `SELECT n.id, n.email, n.name, EXISTS (SELECT 1 FROM totp t WHERE t.nutzer_id = n.id AND t.bestaetigt IS NOT NULL) AS "zweiFaktor"
             FROM nutzer n WHERE n.id = $1`, [nutzer.id]));
        if (!rows[0]) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const { zweiFaktor, ...n } = rows[0];
        return { nutzer: n, zweiFaktor, rechte: [...nutzer.rechte].sort() };
      },
    },
    {
      methode: "POST", pfad: "/api/konto/registrieren", oeffentlich: true, rate: { max: 10, fensterSek: 3600 },
      body: z.object({ email: Email, passwort: Passwort, name: z.string().trim().max(100).default("") }).strict(),
      handler: async ({ body }) => {
        if (!ctx.config.registrierung) throw new HttpFehler("verboten", "Registrierung ist aus");
        // Hash zuerst: sonst antwortet eine bestehende Adresse um die Hash-Dauer schneller.
        const hash = await hashePasswort(body.passwort);
        await pruefeNeuesPasswort(ctx, body.passwort);
        await db(ctx).tx(null, async (c) => {
          const r = await c.query<{ id: string }>(
            "INSERT INTO nutzer (email, name, passwort) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id",
            [body.email, body.name, hash]);
          if (r.rows[0]) {
            if (ctx.config.standardRollen.length) {
              const ok = (await c.query<{ name: string }>("SELECT name FROM rollen WHERE name = ANY ($1)", [ctx.config.standardRollen])).rows.map((x) => x.name);
              for (const rolle of ctx.config.standardRollen) if (!ok.includes(rolle)) ctx.log("warn", "Standardrolle unbekannt, Konto ohne Rolle", { rolle });
              if (ok.length) await c.query("INSERT INTO nutzer_rollen (nutzer_id, rolle) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING", [r.rows[0].id, ok]);
            }
            await ctx.events.senden(c, "konto.angelegt", { id: r.rows[0].id });
          }
        });
        // Gleiche Antwort, ob neu oder schon da (Reusable registrierung-ohne-konto-enumeration).
        return new Antwort(202, REGISTRIERT);
      },
    },
    {
      methode: "POST", pfad: "/api/konto/anmelden/zweiter-faktor", oeffentlich: true, rate: { max: ctx.config.anmeldungenProViertelstunde, fensterSek: 900 }, 
      body: z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code: z.string().max(40) }).strict(),
      handler: async ({ body }) => {
        const id = await db(ctx).tx(null, async (c) => {
          // Jeder Versuch zählt, auch der richtige: nach 5 ist das Ticket verbraucht.
          const t = await c.query<{ nutzer_id: string }>(
            `UPDATE anmelde_tickets SET versuche = versuche + 1
              WHERE token_hash = $1 AND ablauf > now() AND versuche < $2 RETURNING nutzer_id`, [tokenHash(body.ticket), TICKET_VERSUCHE]);
          const nutzerId = t.rows[0]?.nutzer_id;
          if (!nutzerId || !(await pruefeZweitenFaktor(c, nutzerId, body.code))) return null;
          await c.query("DELETE FROM anmelde_tickets WHERE token_hash = $1", [tokenHash(body.ticket)]);
          return nutzerId;
        });
        if (!id) throw new HttpFehler("nicht_angemeldet", "Code falsch oder Anmeldung abgelaufen");
        return new Antwort(200, { nutzer: { id } }, { "Set-Cookie": await neueSitzung(ctx, id) });
      },
    },
    {
      methode: "POST", pfad: "/api/konto/totp/einrichten", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const { id } = angemeldet(nutzer);
        const secret = neuesSecret();
        const email = await db(ctx).tx(id, async (c) => {
          // Ein bestätigtes Gerät wird nicht still ersetzt: erst abschalten (mit Passwort + Code).
          const r = await c.query(
            `INSERT INTO totp (nutzer_id, secret) VALUES ($1, $2)
             ON CONFLICT (nutzer_id) DO UPDATE SET secret = excluded.secret, letzter_schritt = NULL, backup_codes = '{}'
             WHERE totp.bestaetigt IS NULL`, [id, secret]);
          if (!r.rowCount) throw new HttpFehler("ungueltig", "Zwei-Faktor ist schon aktiv");
          return (await c.query<{ email: string }>("SELECT email FROM nutzer WHERE id = $1", [id])).rows[0]!.email;
        });
        // Das Frontend zeichnet den QR-Code aus der URI; der Server rendert kein Bild.
        return { secret, uri: otpauthUri(secret, email, ctx.config.aussteller) };
      },
    },
    {
      methode: "POST", pfad: "/api/konto/totp/bestaetigen", oeffentlich: true,
      body: z.object({ code: z.string().regex(/^\d{6}$/) }).strict(),
      handler: async ({ nutzer, body }) => {
        const { id } = angemeldet(nutzer);
        const codes = neueBackupCodes();
        await db(ctx).tx(id, async (c) => {
          const { rows } = await c.query<{ secret: string }>("SELECT secret FROM totp WHERE nutzer_id = $1 AND bestaetigt IS NULL FOR UPDATE", [id]);
          const schritt = rows[0] ? passenderSchritt(rows[0].secret, body.code) : null;
          if (schritt === null) throw new HttpFehler("ungueltig", "Code falsch oder nichts einzurichten");
          await c.query("UPDATE totp SET bestaetigt = now(), letzter_schritt = $2, backup_codes = $3 WHERE nutzer_id = $1",
            [id, schritt, codes.map(backupHash)]);
        });
        // Nur dieses eine Mal im Klartext.
        return { backupCodes: codes };
      },
    },
    {
      methode: "POST", pfad: "/api/konto/totp/abschalten", oeffentlich: true,
      body: z.object({ passwort: z.string().max(PASSWORT_MAX), code: z.string().max(40) }).strict(),
      handler: async ({ nutzer, body }) => {
        const { id } = angemeldet(nutzer);
        await db(ctx).tx(id, async (c) => {
          const pw = (await c.query<{ passwort: string | null }>("SELECT passwort FROM nutzer WHERE id = $1", [id])).rows[0]?.passwort;
          const ok = await pruefePasswort(body.passwort, pw ?? await dummyHash());
          if (!pw || !ok || !(await pruefeZweitenFaktor(c, id, body.code))) throw new HttpFehler("verboten", "Passwort oder Code falsch");
          await c.query("DELETE FROM totp WHERE nutzer_id = $1", [id]);
        });
        return undefined;
      },
    },
    ...adminRouten({
      db: () => db(ctx), alleRechte: opt.alleRechte, hashePasswort, pruefeNeuesPasswort: (pw) => pruefeNeuesPasswort(ctx, pw),
      email: Email, passwort: Passwort, angelegt: (c, id) => ctx.events.senden(c, "konto.angelegt", { id }), log: ctx.log, audit: ctx.audit,
    }),
    ...passkeyRouten({ config: ctx.config.passkeys, db: () => db(ctx), angemeldet, neueSitzung: (id) => neueSitzung(ctx, id), drossel: { max: ctx.config.anmeldungenProViertelstunde, fensterSek: 900 } }),
    {
      methode: "POST", pfad: "/api/konto/setup", oeffentlich: true, rate: { max: 20, fensterSek: 900 },
      body: z.object({ email: Email, passwort: Passwort, name: z.string().trim().max(100).default("") }).strict(),
      handler: async ({ body, req, log }) => {
        // Ohne SETUP_TOKEN in der Umgebung bleibt /setup zu.
        if (fehlversuche >= SETUP_MAX_FEHLVERSUCHE) throw new HttpFehler("verboten", "Setup gesperrt (zu viele Fehlversuche), Neustart nötig");
        const t = req.headers["x-setup-token"];
        if (!setupTokenOk(typeof t === "string" ? t : undefined, opt.env.SETUP_TOKEN)) {
          fehlversuche++;
          log("warn", "Setup mit falschem oder fehlendem Token", { fehlversuche });
          throw new HttpFehler("verboten", "Setup-Token fehlt oder ist falsch");
        }
        const hash = await hashePasswort(body.passwort);
        await pruefeNeuesPasswort(ctx, body.passwort);
        const id = await db(ctx).tx(null, async (c) => {
          // Zwei gleichzeitige Setups: das zweite wartet hier und sieht dann den Owner.
          await c.query("SELECT pg_advisory_xact_lock(hashtext('konto.setup'))");
          const da = await c.query("SELECT 1 FROM nutzer_rollen WHERE rolle = $1 LIMIT 1", [OWNER]);
          if (da.rowCount) throw new HttpFehler("verboten", "Setup bereits abgeschlossen");
          const r = await c.query<{ id: string }>(
            `INSERT INTO nutzer (email, name, passwort) VALUES ($1, $2, $3)
             ON CONFLICT (email) DO UPDATE SET passwort = excluded.passwort RETURNING id, (xmax = 0) AS neu`,
            [body.email, body.name, hash]);
          const n = r.rows[0] as { id: string; neu: boolean };
          await c.query("INSERT INTO nutzer_rollen (nutzer_id, rolle) VALUES ($1, $2)", [n.id, OWNER]);
          if (n.neu) await ctx.events.senden(c, "konto.angelegt", { id: n.id });
          await ctx.audit.log(c, { aktion: "owner_eingerichtet", ziel: n.id, details: { neu: n.neu } });
          return n.id;
        });
        log("info", "Erster Owner angelegt", { nutzer: id });
        return new Antwort(201, { nutzer: { id } }, { "Set-Cookie": await neueSitzung(ctx, id) });
      },
    },
  ],
  });
}
