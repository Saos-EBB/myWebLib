import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `chat` (Handoff docs/kernel/module/chat.md): Direkt- und Gruppennachrichten.
 * Senden per POST, Empfangen per Kernel-SSE (`ctx.echtzeit`, k08) statt socket.io: der Host gibt Modulen keinen
 * `upgrade`-Haken, und ein Prozess pro Mandant braucht keinen Redis-Adapter. Sperren, Namen und Bilder kommen als
 * Snapshots aus Events (moderation, profil, medien), das Modul importiert kein anderes Modul.
 * Herkunft der Konstanten: skeletons/s4-community/backend/src/modules/core/chat (Seitengröße MESSAGES_PAGE = 50,
 * Textlänge SendMessageDto = 10 000, Senden höchstens 20 in 10 s aus MSG_LIMIT/MSG_WINDOW_MS im Gateway).
 * Keyset-Cursor nach dem Muster Reusable `keyset-pagination-opaker-cursor`.
 */

export const MODERIEREN = "chat.moderieren";
export const SEITE = 50;
export const TEXT_MAX = 10_000;
export const LIMIT_ANZAHL = 20;
export const LIMIT_SEKUNDEN = 10;
const GRUND = /^[a-z][a-z0-9_]{0,29}$/;

export const ChatConfig = z.object({
  /** Gruppen an: ohne diesen Schlüssel gibt es nur Direktnachrichten. Die Obergrenze setzt der Mandant (kein Standard). */
  gruppen: z.object({ maxTeilnehmer: z.number().int().min(3) }).strict().optional(),
}).strict();
export type ChatConfig = z.output<typeof ChatConfig>;

export const NachrichtGesendet = z.object({
  unterhaltungId: z.uuid(), nachrichtId: z.uuid(), absenderId: z.uuid(), empfaengerId: z.uuid(),
}).strict();
export const Gemeldet = z.object({
  nachrichtId: z.uuid(), unterhaltungId: z.uuid(), melderId: z.uuid(), gemeldetId: z.uuid(),
  grund: z.string().regex(GRUND), text: z.string().max(2000),
}).strict();

const Uuid = z.uuid();
const Id = z.object({ id: z.uuid() });

function db(ctx: ModulKontext<ChatConfig>) {
  if (!ctx.db) throw new Error("chat braucht eine Datenbank");
  return ctx.db;
}

function sitzung(nutzer: Nutzer | null): Nutzer {
  if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return nutzer;
}

const nichtGefunden = () => new HttpFehler("nicht_gefunden", "Nicht gefunden");

/** Ungültige ID und fremde Unterhaltung sehen gleich aus. */
function uuid(w: unknown): string {
  const r = Uuid.safeParse(w);
  if (!r.success) throw nichtGefunden();
  return r.data;
}

const AKTIV = "(bis IS NULL OR bis > now())";

async function gesperrt(c: PoolClient, userId: string): Promise<boolean> {
  return (await c.query(`SELECT 1 FROM sperren WHERE user_id = $1 AND ${AKTIV}`, [userId])).rowCount === 1;
}

async function teilnehmerIds(c: PoolClient, unterhaltungId: string): Promise<string[]> {
  return (await c.query<{ user_id: string }>("SELECT user_id FROM teilnehmer WHERE unterhaltung_id = $1 ORDER BY user_id", [unterhaltungId])).rows.map((r) => r.user_id);
}

/** Zeile der Unterhaltung sperren, wenn `userId` Teilnehmer ist; sonst 404 (kein Hinweis, ob es sie gibt). */
async function alsTeilnehmer(c: PoolClient, unterhaltungId: string, userId: string): Promise<{ art: "direkt" | "gruppe" }> {
  const r = await c.query<{ art: "direkt" | "gruppe" }>(
    `SELECT u.art FROM unterhaltungen u JOIN teilnehmer t ON t.unterhaltung_id = u.id AND t.user_id = $2 WHERE u.id = $1`, [unterhaltungId, userId]);
  if (!r.rows[0]) throw nichtGefunden();
  return r.rows[0];
}

// --- Cursor: base64url aus Zeit (Mikrosekunden als Text, JS-Date kennt nur Millisekunden) und id ---
const ZEIT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const kodiere = (zeit: string, id: string) => Buffer.from(`${zeit}|${id}`).toString("base64url");
function dekodiere(cursor: string): { zeit: string; id: string } {
  const [zeit, id, ...rest] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (rest.length || !zeit || !id || !ZEIT.test(zeit) || !Uuid.safeParse(id).success) throw new HttpFehler("ungueltig", "Ungültiger Cursor");
  return { zeit, id };
}

interface NachrichtZeile {
  id: string;
  unterhaltung_id: string;
  absender_id: string;
  inhalt: string | null;
  medien_id: string | null;
  varianten: string[] | null;
  gesendet: Date;
  zeit: string;
  geloescht: Date | null;
}

const NACHRICHT_SQL = `SELECT n.id, n.unterhaltung_id, n.absender_id, n.inhalt, n.medien_id, b.varianten, n.gesendet, n.geloescht,
       to_char(n.gesendet AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS zeit
  FROM nachrichten n LEFT JOIN bilder b ON b.id = n.medien_id`;

export const bildAus = (id: string | null, varianten: string[] | null) =>
  id && varianten ? { id, varianten: Object.fromEntries(varianten.map((v) => [v, `/medien/${id}/${v}`])) } : null;

const nachricht = (z: NachrichtZeile) => ({
  id: z.id, unterhaltungId: z.unterhaltung_id, absenderId: z.absender_id,
  inhalt: z.inhalt, medienId: z.medien_id, bild: bildAus(z.medien_id, z.varianten),
  gesendet: z.gesendet, geloescht: z.geloescht !== null,
});

async function entfernen(ctx: ModulKontext<ChatConfig>, id: string) {
  await db(ctx).tx(null, async (c) => {
    // Eigene Nachrichten ganz löschen (nicht nur leeren): Personendaten weg, nicht bloß versteckt.
    await c.query("DELETE FROM nachrichten WHERE absender_id = $1", [id]);
    await c.query("DELETE FROM teilnehmer WHERE user_id = $1", [id]);
    await c.query("DELETE FROM sperren WHERE user_id = $1", [id]);
    await c.query("DELETE FROM personen WHERE user_id = $1", [id]);
    await c.query("DELETE FROM bilder WHERE besitzer = $1", [id]);
    await c.query("DELETE FROM unterhaltungen u WHERE NOT EXISTS (SELECT 1 FROM teilnehmer t WHERE t.unterhaltung_id = u.id)");
  });
}

/** Nach dem Commit: an alle Teilnehmer, auch an die eigenen Tabs des Absenders. */
function live(ctx: ModulKontext<ChatConfig>, ids: readonly string[], event: string, daten: unknown) {
  for (const id of ids) {
    try { ctx.echtzeit.an({ nutzer: id }, event, daten); } catch { /* Live ist nur Komfort, die Zeile liegt in der DB */ }
  }
}

async function unterhaltungAnlegen(ctx: ModulKontext<ChatConfig>, nutzer: Nutzer, body: { mit: string[]; titel?: string | undefined }) {
  const mit = [...new Set(body.mit)];
  if (mit.includes(nutzer.id)) throw new HttpFehler("ungueltig", "Mit sich selbst geht nicht");
  const gruppe = mit.length > 1;
  if (gruppe) {
    const g = ctx.config.gruppen;
    if (!g) throw new HttpFehler("ungueltig", "Gruppen sind nicht aktiv");
    if (mit.length + 1 > g.maxTeilnehmer) throw new HttpFehler("ungueltig", `Höchstens ${g.maxTeilnehmer} Teilnehmer`);
  }
  return db(ctx).tx(nutzer.id, async (c) => {
    if (await gesperrt(c, nutzer.id)) throw new HttpFehler("verboten", "Du bist gesperrt");
    // Gegenüber nur, wenn bekannt und nicht privat; sonst 404, ohne zu verraten, ob es die Person gibt.
    const bekannt = await c.query("SELECT 1 FROM personen WHERE user_id = ANY ($1::uuid[]) AND sichtbarkeit <> 'privat'", [mit]);
    if (bekannt.rowCount !== mit.length) throw nichtGefunden();
    if (!gruppe) {
      const schluessel = [nutzer.id, mit[0]!].sort().join(":");
      const neu = await c.query<{ id: string }>(
        `INSERT INTO unterhaltungen (art, direkt_schluessel, erstellt_von) VALUES ('direkt', $1, $2) ON CONFLICT (direkt_schluessel) DO NOTHING RETURNING id`,
        [schluessel, nutzer.id]);
      const id = neu.rows[0]?.id ?? (await c.query<{ id: string }>("SELECT id FROM unterhaltungen WHERE direkt_schluessel = $1", [schluessel])).rows[0]!.id;
      // Wer ausgetreten war, ist wieder dabei: eine neue Anfrage startet das Gespräch neu.
      await c.query("INSERT INTO teilnehmer (unterhaltung_id, user_id) SELECT $1, x FROM unnest($2::uuid[]) x ON CONFLICT DO NOTHING", [id, [nutzer.id, mit[0]]]);
      return new Antwort(neu.rows[0] ? 201 : 200, { id, art: "direkt" });
    }
    const r = await c.query<{ id: string }>(
      "INSERT INTO unterhaltungen (art, titel, erstellt_von) VALUES ('gruppe', $1, $2) RETURNING id", [body.titel ?? null, nutzer.id]);
    const id = r.rows[0]!.id;
    await c.query("INSERT INTO teilnehmer (unterhaltung_id, user_id) SELECT $1, x FROM unnest($2::uuid[]) x", [id, [nutzer.id, ...mit]]);
    return new Antwort(201, { id, art: "gruppe" });
  });
}

async function liste(ctx: ModulKontext<ChatConfig>, nutzer: Nutzer) {
  return db(ctx).tx(nutzer.id, async (c) => {
    const u = await c.query<{ id: string; art: string; titel: string | null; letzte_nachricht: Date | null; erstellt: Date }>(
      `SELECT u.id, u.art, u.titel, u.letzte_nachricht, u.erstellt FROM unterhaltungen u JOIN teilnehmer t ON t.unterhaltung_id = u.id AND t.user_id = $1
        ORDER BY COALESCE(u.letzte_nachricht, u.erstellt) DESC, u.id DESC LIMIT 200`, [nutzer.id]);
    const ids = u.rows.map((r) => r.id);
    const p = await c.query<{ unterhaltung_id: string; user_id: string; anzeigename: string | null; bild_medien_id: string | null; varianten: string[] | null }>(
      `SELECT t.unterhaltung_id, t.user_id, p.anzeigename, p.bild_medien_id, b.varianten
         FROM teilnehmer t LEFT JOIN personen p ON p.user_id = t.user_id LEFT JOIN bilder b ON b.id = p.bild_medien_id
        WHERE t.unterhaltung_id = ANY ($1::uuid[]) ORDER BY t.user_id`, [ids]);
    const l = await c.query<NachrichtZeile>(
      `SELECT x.* FROM unnest($1::uuid[]) AS u(id)
         CROSS JOIN LATERAL (${NACHRICHT_SQL} WHERE n.unterhaltung_id = u.id ORDER BY n.gesendet DESC, n.id DESC LIMIT 1) x`, [ids]);
    return {
      unterhaltungen: u.rows.map((r) => ({
        id: r.id, art: r.art, titel: r.titel, erstellt: r.erstellt, letzteNachrichtAm: r.letzte_nachricht,
        teilnehmer: p.rows.filter((x) => x.unterhaltung_id === r.id).map((x) => ({
          id: x.user_id, anzeigename: x.anzeigename, bild: bildAus(x.bild_medien_id, x.varianten),
        })),
        // Gelöschte Nachrichten kommen ohne Inhalt aus der DB (inhalt und medien_id sind leer).
        letzteNachricht: l.rows.filter((x) => x.unterhaltung_id === r.id).map(nachricht)[0] ?? null,
      })),
    };
  });
}

async function seite(ctx: ModulKontext<ChatConfig>, nutzer: Nutzer, unterhaltungId: string, vor: string | undefined) {
  const cursor = vor === undefined ? null : dekodiere(vor);
  return db(ctx).tx(nutzer.id, async (c) => {
    await alsTeilnehmer(c, unterhaltungId, nutzer.id);
    const r = await c.query<NachrichtZeile>(
      `${NACHRICHT_SQL} WHERE n.unterhaltung_id = $1 AND ($2::timestamptz IS NULL OR (n.gesendet, n.id) < ($2::timestamptz, $3::uuid))
        ORDER BY n.gesendet DESC, n.id DESC LIMIT ${SEITE + 1}`,
      [unterhaltungId, cursor?.zeit ?? null, cursor?.id ?? null]);
    const mehr = r.rows.length > SEITE;
    const zeilen = r.rows.slice(0, SEITE);
    const aelteste = zeilen[zeilen.length - 1];
    return {
      nachrichten: zeilen.reverse().map(nachricht),
      naechster: mehr && aelteste ? kodiere(aelteste.zeit, aelteste.id) : null,
    };
  });
}

async function senden(ctx: ModulKontext<ChatConfig>, nutzer: Nutzer, unterhaltungId: string, body: { inhalt?: string | undefined; medienId?: string | undefined }) {
  const r = await db(ctx).tx(nutzer.id, async (c) => {
    // Zwei Abfragen statt acht (Profil bei 1.600 Nachrichten/s: Round-Trips kosteten Kernel-CPU und DB-Wartezeit).
    // 1) Alle Prüfungen auf einmal, dazu der Lock je Person: er hält die Grenze bei parallelen Sendungen.
    const p = await c.query<{ teil: boolean; gesperrt: boolean; alle: string[]; bild: boolean; varianten: string[] | null }>(
      `SELECT EXISTS (SELECT 1 FROM unterhaltungen u JOIN teilnehmer t ON t.unterhaltung_id = u.id AND t.user_id = $2 WHERE u.id = $1) AS teil,
              EXISTS (SELECT 1 FROM sperren WHERE user_id = $2 AND ${AKTIV}) AS gesperrt,
              ARRAY(SELECT user_id FROM teilnehmer WHERE unterhaltung_id = $1 ORDER BY user_id) AS alle,
              EXISTS (SELECT 1 FROM bilder WHERE id = $3 AND besitzer = $2) AS bild,
              (SELECT varianten FROM bilder WHERE id = $3 AND besitzer = $2) AS varianten,
              pg_advisory_xact_lock(hashtextextended('chat.senden:' || $2, 0))::text AS sperre`,
      [unterhaltungId, nutzer.id, body.medienId ?? null]);
    const pr = p.rows[0]!;
    if (!pr.teil) throw nichtGefunden();
    if (pr.gesperrt) throw new HttpFehler("verboten", "Du bist gesperrt");
    const alle = pr.alle;
    const empfaenger = alle.filter((x) => x !== nutzer.id);
    if (empfaenger.length === 0) throw new HttpFehler("konflikt", "Niemand mehr in dieser Unterhaltung");
    if (body.medienId && !pr.bild) throw new HttpFehler("ungueltig", "Bild unbekannt oder nicht von dir");
    // 2) Grenze, Einfügen und letzte_nachricht in einer Anweisung. Sie beginnt nach dem Lock, ihr Snapshot sieht also
    //    parallele Sendungen derselben Person (READ COMMITTED: ein Snapshot je Anweisung).
    const ins = await c.query<NachrichtZeile>(
      `WITH neu AS (
         INSERT INTO nachrichten (unterhaltung_id, absender_id, inhalt, medien_id)
         SELECT $1::uuid, $2::uuid, $3::text, $4::uuid
         WHERE (SELECT count(*) FROM nachrichten WHERE absender_id = $2::uuid AND gesendet > clock_timestamp() - make_interval(secs => $5)) < $6
         RETURNING id, unterhaltung_id, absender_id, inhalt, medien_id, NULL::text[] AS varianten, gesendet, geloescht, '' AS zeit),
       zuletzt AS (UPDATE unterhaltungen u SET letzte_nachricht = neu.gesendet FROM neu WHERE u.id = neu.unterhaltung_id)
       SELECT * FROM neu`,
      [unterhaltungId, nutzer.id, body.inhalt ?? null, body.medienId ?? null, LIMIT_SEKUNDEN, LIMIT_ANZAHL]);
    const z = ins.rows[0];
    if (!z) throw new HttpFehler("zu_viele", "Zu viele Nachrichten, bitte kurz warten");
    z.varianten = body.medienId ? pr.varianten : null;
    // Je Empfänger ein Event, ohne Inhalt: Hörer (Glocke) brauchen nur zu wissen, dass etwas da ist.
    for (const e of empfaenger) await ctx.events.senden(c, "chat.nachricht_gesendet", { unterhaltungId, nachrichtId: z.id, absenderId: nutzer.id, empfaengerId: e });
    return { nachricht: nachricht(z), alle };
  });
  // Erst nach dem Commit, sonst holt der Browser eine Nachricht, die es noch nicht gibt.
  live(ctx, r.alle, "chat.nachricht", { unterhaltungId, nachricht: r.nachricht });
  return new Antwort(201, r.nachricht);
}

export default defineModul({
  name: "chat",
  version: "0.1.0",
  zweck: "Direkt- und Gruppennachrichten.",
  status: "live",
  bedarf: { ramMb: 23, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["profil"],
  // nutzt: nur Reihenfolge beim Start; chat ruft keine Ports auf und importiert nichts aus moderation/medien.
  nutzt: ["moderation", "medien"],
  config: ChatConfig,
  rechte: [MODERIEREN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Nachrichten", pfad: "/chat" }] },
  events: {
    sendet: { "chat.nachricht_gesendet": NachrichtGesendet, "chat.gemeldet": Gemeldet },
    // Alle idempotent: zweimal zugestellt ergibt denselben Zustand.
    hoert: {
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, Id.parse(d).id); },
      "moderation.gesperrt": async (d, ctx) => {
        const s = z.object({ id: z.uuid(), bis: z.iso.datetime({ offset: true }).nullable() }).parse(d);
        await db(ctx).tx(null, (c) => c.query(
          "INSERT INTO sperren (user_id, bis) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET bis = EXCLUDED.bis", [s.id, s.bis]));
      },
      "moderation.entsperrt": async (d, ctx) => {
        await db(ctx).tx(null, (c) => c.query("DELETE FROM sperren WHERE user_id = $1", [Id.parse(d).id]));
      },
      "profil.geaendert": async (d, ctx) => {
        const p = z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) }).parse(d);
        await db(ctx).tx(null, (c) => c.query(
          `INSERT INTO personen (user_id, anzeigename, bild_medien_id, sichtbarkeit) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id) DO UPDATE SET anzeigename = EXCLUDED.anzeigename, bild_medien_id = EXCLUDED.bild_medien_id, sichtbarkeit = EXCLUDED.sichtbarkeit`,
          [p.id, p.anzeigename, p.bildMedienId, p.sichtbarkeit]));
      },
      "medien.hochgeladen": async (d, ctx) => {
        const m = z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }).parse(d);
        await db(ctx).tx(null, (c) => c.query("INSERT INTO bilder (id, besitzer, varianten) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING", [m.id, m.besitzer, m.varianten]));
      },
      "medien.geloescht": async (d, ctx) => {
        const m = z.object({ id: z.uuid(), besitzer: z.uuid() }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("DELETE FROM bilder WHERE id = $1", [m.id]);
          // Eine reine Bildnachricht wird zur gelöschten (die Zeile braucht inhalt, medien_id oder geloescht).
          await c.query("UPDATE nachrichten SET medien_id = NULL, geloescht = CASE WHEN inhalt IS NULL THEN COALESCE(geloescht, now()) ELSE geloescht END WHERE medien_id = $1", [m.id]);
          await c.query("UPDATE personen SET bild_medien_id = NULL WHERE bild_medien_id = $1", [m.id]);
        });
      },
    },
  },
  daten: [
    { tabelle: "unterhaltungen", personenbezug: ["erstellt_von", "titel"], zweck: "Kommunikation zwischen Nutzern", aufbewahrung: "bis-loeschung" },
    { tabelle: "teilnehmer", personenbezug: ["user_id"], zweck: "Kommunikation zwischen Nutzern", aufbewahrung: "bis-loeschung" },
    { tabelle: "nachrichten", personenbezug: ["inhalt", "absender_id", "medien_id"], zweck: "Kommunikation zwischen Nutzern", aufbewahrung: "bis-loeschung" },
    { tabelle: "personen", personenbezug: ["anzeigename", "bild_medien_id"], zweck: "Anzeige der Gegenüber", aufbewahrung: "bis-loeschung" },
    { tabelle: "sperren", personenbezug: ["user_id", "bis"], zweck: "Schutz der Community", aufbewahrung: "bis-loeschung" },
    { tabelle: "bilder", personenbezug: ["besitzer"], zweck: "Prüfen, wem ein Bild gehört", aufbewahrung: "bis-loeschung" },
  ],
  // Nur Eigenes: Nachrichten anderer sind deren Personendaten.
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    nachrichten: (await c.query(
      `SELECT unterhaltung_id AS "unterhaltungId", gesendet, inhalt, medien_id AS "medienId", geloescht FROM nachrichten WHERE absender_id = $1 ORDER BY gesendet, id`, [id])).rows,
    teilnahmen: (await c.query(`SELECT unterhaltung_id AS "unterhaltungId", beigetreten FROM teilnehmer WHERE user_id = $1 ORDER BY beigetreten`, [id])).rows,
  })),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM nachrichten LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/chat/unterhaltungen", oeffentlich: true,
      handler: async ({ nutzer }) => liste(ctx, sitzung(nutzer)),
    },
    {
      methode: "POST", pfad: "/api/chat/unterhaltungen", oeffentlich: true,
      body: z.object({ mit: z.array(z.uuid()).min(1).max(100), titel: z.string().trim().min(1).max(100).optional() }).strict(),
      handler: async ({ body, nutzer }) => unterhaltungAnlegen(ctx, sitzung(nutzer), body),
    },
    {
      methode: "GET", pfad: "/api/chat/:id/nachrichten", oeffentlich: true,
      query: z.object({ vor: z.string().max(200).optional() }).strict(),
      handler: async ({ params, query, nutzer }) => seite(ctx, sitzung(nutzer), uuid(params.id), query.vor),
    },
    {
      methode: "POST", pfad: "/api/chat/:id/nachrichten", oeffentlich: true,
      body: z.object({ inhalt: z.string().trim().min(1).max(TEXT_MAX).optional(), medienId: z.uuid().optional() }).strict()
        .refine((b) => b.inhalt !== undefined || b.medienId !== undefined, "Text oder Bild nötig"),
      handler: async ({ params, body, nutzer }) => senden(ctx, sitzung(nutzer), uuid(params.id), body),
    },
    {
      // Eigene Nachricht löschen: Inhalt und Bild weg, die Zeile bleibt als „gelöscht“.
      methode: "DELETE", pfad: "/api/chat/nachrichten/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const me = sitzung(nutzer);
        const id = uuid(params.id);
        const alle = await db(ctx).tx(me.id, async (c) => {
          const r = await c.query<{ unterhaltung_id: string }>("SELECT unterhaltung_id FROM nachrichten WHERE id = $1 AND absender_id = $2 FOR UPDATE", [id, me.id]);
          if (!r.rows[0]) throw nichtGefunden();
          await c.query("UPDATE nachrichten SET inhalt = NULL, medien_id = NULL, geloescht = COALESCE(geloescht, now()) WHERE id = $1", [id]);
          return { unterhaltungId: r.rows[0].unterhaltung_id, ids: await teilnehmerIds(c, r.rows[0].unterhaltung_id) };
        });
        live(ctx, alle.ids, "chat.geloescht", { unterhaltungId: alle.unterhaltungId, nachrichtId: id });
        return undefined;
      },
    },
    {
      // Moderation entfernt nur, was gemeldet wurde.
      methode: "POST", pfad: "/api/chat/nachrichten/:id/entfernen", recht: MODERIEREN,
      body: z.object({ grund: z.string().trim().min(1).max(500) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const r = await db(ctx).tx(nutzer!.id, async (c) => {
          const n = await c.query<{ unterhaltung_id: string; absender_id: string }>(
            "UPDATE nachrichten SET inhalt = NULL, medien_id = NULL, geloescht = COALESCE(geloescht, now()) WHERE id = $1 AND gemeldet RETURNING unterhaltung_id, absender_id", [id]);
          if (!n.rows[0]) throw nichtGefunden();
          await ctx.audit.log(c, { aktion: "nachricht_entfernt", ziel: id, grund: body.grund, details: { absender: n.rows[0].absender_id } });
          return { unterhaltungId: n.rows[0].unterhaltung_id, ids: await teilnehmerIds(c, n.rows[0].unterhaltung_id) };
        });
        live(ctx, r.ids, "chat.geloescht", { unterhaltungId: r.unterhaltungId, nachrichtId: id });
        return undefined;
      },
    },
    {
      methode: "POST", pfad: "/api/chat/nachrichten/:id/melden", oeffentlich: true,
      body: z.object({ grund: z.string().regex(GRUND), text: z.string().trim().max(2000).default("") }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const me = sitzung(nutzer);
        const id = uuid(params.id);
        await db(ctx).tx(me.id, async (c) => {
          const n = await c.query<{ unterhaltung_id: string; absender_id: string }>(
            `SELECT n.unterhaltung_id, n.absender_id FROM nachrichten n JOIN teilnehmer t ON t.unterhaltung_id = n.unterhaltung_id AND t.user_id = $2
              WHERE n.id = $1 AND n.geloescht IS NULL`, [id, me.id]);
          if (!n.rows[0]) throw nichtGefunden();
          if (n.rows[0].absender_id === me.id) throw new HttpFehler("ungueltig", "Eigene Nachrichten melden geht nicht");
          await c.query("UPDATE nachrichten SET gemeldet = true WHERE id = $1", [id]);
          // Mit der Notiz der meldenden Person, nicht mit dem Inhalt: den liest die Moderation nur über GET /api/chat/nachrichten/:id.
          await ctx.events.senden(c, "chat.gemeldet", { nachrichtId: id, unterhaltungId: n.rows[0].unterhaltung_id, melderId: me.id, gemeldetId: n.rows[0].absender_id, grund: body.grund, text: body.text });
        });
        return new Antwort(202, { gemeldet: true });
      },
    },
    {
      // Nur gemeldete Nachrichten, ohne Kontext; jedes Lesen steht im Audit-Log.
      methode: "GET", pfad: "/api/chat/nachrichten/:id", recht: MODERIEREN,
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        return db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query<NachrichtZeile>(`${NACHRICHT_SQL} WHERE n.id = $1 AND n.gemeldet`, [id]);
          if (!r.rows[0]) throw nichtGefunden();
          await ctx.audit.log(c, { aktion: "gemeldete_gelesen", ziel: id, details: { absender: r.rows[0].absender_id } });
          return nachricht(r.rows[0]);
        });
      },
    },
    {
      methode: "DELETE", pfad: "/api/chat/:id/teilnahme", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const me = sitzung(nutzer);
        const id = uuid(params.id);
        await db(ctx).tx(me.id, async (c) => {
          // Zeile sperren: zwei gleichzeitig Austretende dürfen die Unterhaltung nicht beide stehen lassen.
          await c.query("SELECT 1 FROM unterhaltungen WHERE id = $1 FOR UPDATE", [id]);
          const r = await c.query("DELETE FROM teilnehmer WHERE unterhaltung_id = $1 AND user_id = $2", [id, me.id]);
          if (!r.rowCount) throw nichtGefunden();
          if ((await teilnehmerIds(c, id)).length === 0) await c.query("DELETE FROM unterhaltungen WHERE id = $1", [id]);
        });
        return undefined;
      },
    },
  ],
});
