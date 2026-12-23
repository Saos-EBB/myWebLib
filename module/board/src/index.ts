import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";
import { imUmkreis, orteAktiv, ortPruefen, type Stufe } from "./umkreis";

/**
 * Modul `board` (Handoff docs/kernel/module/board.md): Schwarzes Brett mit Beiträgen und Antworten.
 * Herkunft: skeletons/s4-community/backend/src/modules/core/board (Kiez: Arten, Laufzeit 14 Tage, Drosselung, einmalige
 * Zustimmung für öffentliche Aushänge). Keyset-Cursor nach Reusable keyset-pagination-opaker-cursor.
 * Autoren kommen als Snapshot aus `profil.geaendert`, Sperren aus `moderation.gesperrt`: kein Import, kein Port nach profil.
 */

export const MODERIEREN = "board.moderieren";
const KATEGORIE = /^[a-z][a-z0-9_]{0,29}$/;
const GRUND = /^[a-z][a-z0-9_]{0,29}$/;

export const BoardConfig = z.object({
  /** Wählbare Kategorien (Kiez: BOARD_KINDS). Anzeigename im UI = Schlüssel. */
  kategorien: z.array(z.string().regex(KATEGORIE)).min(1).default(["suche", "biete", "verschenke", "treffen"]),
  /** So lange bleibt ein Beitrag sichtbar (Kiez: BOARD_POST_DAYS). */
  laufzeitTage: z.number().int().positive().default(14),
  /** Drosselung je Person und Stunde (Kiez: Throttle von create/tear). */
  beitraegeProStunde: z.number().int().positive().default(10),
  antwortenProStunde: z.number().int().positive().default(30),
  /** Standard-Umkreis des Filters, wenn der Leser keinen `km` schickt (Kiez: profiles.search_radius_km). Port-Grenze 20000. */
  umkreisKm: z.number().int().min(1).max(20000).default(20),
}).strict();
export type BoardConfig = z.output<typeof BoardConfig>;

const Uuid = z.uuid();
const SICHT = ["angemeldet", "oeffentlich"] as const;

/** Kein Text, kein Titel: der Empfänger lädt den Beitrag über die Route mit Rechteprüfung. */
export const BoardAntwort = z.object({ beitragId: z.uuid(), antwortId: z.uuid(), von: z.uuid(), an: z.uuid() }).strict();
export const BoardGemeldet = z.object({
  melderId: z.uuid(), gemeldetId: z.uuid(), beitragId: z.uuid(), antwortId: z.uuid().nullable(),
  grund: z.string().regex(GRUND), text: z.string().max(2000),
}).strict();

function db(ctx: ModulKontext<BoardConfig>) {
  if (!ctx.db) throw new Error("board braucht eine Datenbank");
  return ctx.db;
}

const AKTIV_GESPERRT = (u: string) => `EXISTS (SELECT 1 FROM sperren s WHERE s.user_id = ${u} AND (s.bis IS NULL OR s.bis > now()))`;
/** $1 = Nutzer-ID oder NULL (Gast). Abgelaufen und gesperrte Autoren sind weg, eigene Beiträge bleiben (solange nicht abgelaufen). */
const SICHTBAR = `b.laeuft_ab > now() AND ($1::uuid IS NOT NULL OR b.sichtbarkeit = 'oeffentlich')
  AND (b.user_id = $1 OR NOT ${AKTIV_GESPERRT("b.user_id")})`;

interface Autorzeile { user_id: string; anzeigename: string | null; bild_medien_id: string | null; a_sicht: "oeffentlich" | "angemeldet" | "privat" | null }

/** Autor so zeigen, wie das Profil es erlaubt. Gäste bekommen nie die ID. */
function autor(z: Autorzeile, betrachter: string | null) {
  const offen = z.user_id === betrachter || z.a_sicht === "oeffentlich" || (betrachter !== null && z.a_sicht === "angemeldet");
  return {
    ...(betrachter === null ? {} : { id: z.user_id }),
    anzeigename: offen ? z.anzeigename : null,
    bildMedienId: offen ? z.bild_medien_id : null,
  };
}

interface BeitragZeile extends Autorzeile {
  id: string; kategorie: string; titel: string; text: string; strasse: string | null; sichtbarkeit: string; ort_id: string | null; ort_name: string | null;
  laeuft_ab: Date; erstellt: Date; cursor_ts: string; antworten: number;
}
const BEITRAG = `SELECT b.id, b.user_id, b.kategorie, b.titel, b.text, b.strasse, b.sichtbarkeit, b.ort_id, b.ort_name, b.laeuft_ab, b.erstellt,
    to_char(b.erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
    a.anzeigename, a.bild_medien_id, a.sichtbarkeit AS a_sicht,
    (SELECT count(*)::int FROM antworten x WHERE x.beitrag_id = b.id) AS antworten
  FROM beitraege b LEFT JOIN autoren a ON a.user_id = b.user_id`;

/** `entfernung` nur mit Umkreisfilter (Stufe), sonst null. Nie Kilometer oder Koordinaten. */
const beitragAussen = (z: BeitragZeile, betrachter: string | null, stufen: ReadonlyMap<number, Stufe> | null = null) => ({
  id: z.id, kategorie: z.kategorie, titel: z.titel, text: z.text, strasse: z.strasse, sichtbarkeit: z.sichtbarkeit,
  ort: z.ort_id === null ? null : { id: Number(z.ort_id), name: z.ort_name! },
  entfernung: z.ort_id === null ? null : (stufen?.get(Number(z.ort_id)) ?? null),
  laeuftAb: z.laeuft_ab, erstellt: z.erstellt, autor: autor(z, betrachter), antworten: z.antworten, mein: z.user_id === betrachter,
});

/** Opaker Cursor: base64url von `erstellt|id`. Mikrosekunden bleiben als Text erhalten. */
const CURSOR_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const cursorBauen = (z: { cursor_ts: string; id: string }) => Buffer.from(`${z.cursor_ts}|${z.id}`).toString("base64url");
function cursorLesen(s: string): { ts: string; id: string } {
  const [ts, id, rest] = Buffer.from(s, "base64url").toString("utf8").split("|");
  if (rest !== undefined || !ts || !CURSOR_TS.test(ts) || !Uuid.safeParse(id).success) throw new HttpFehler("ungueltig", "Ungültiger Cursor");
  return { ts, id: id! };
}

/** Pro Person nur eine Schreibaktion gleichzeitig, damit die Stundengrenze hält (Muster moderation). */

/**
 * Profil und Sperre prüfen, dazu der Lock je Person und Art (hält die Stundengrenze bei parallelen Anfragen), in einer
 * Abfrage (Lasttest-Eval 2026-12: Beitrag posten machte 8 Round-Trips). Die Grenze selbst prüft das INSERT (`UNTER_GRENZE`):
 * es ist eine spätere Anweisung, ihr Snapshot sieht also, was parallele Anfragen derselben Person vor dem Lock geschrieben haben.
 */
async function pruefeSchreiben(c: PoolClient, art: "beitrag" | "antwort", userId: string) {
  const { rows: [r] } = await c.query<{ autor: boolean; gesperrt: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM autoren WHERE user_id = $1) AS autor, ${AKTIV_GESPERRT("$1::uuid")} AS gesperrt,
            pg_advisory_xact_lock(hashtextextended($2 || $1, 0))::text AS sperre`, [userId, `board.${art}:`]);
  if (!r!.autor) throw new HttpFehler("ungueltig", "Bitte zuerst ein Profil anlegen");
  if (r!.gesperrt) throw new HttpFehler("verboten", "Du bist gesperrt");
}
/** WHERE-Teil fürs INSERT … SELECT: weniger als `max` eigene Zeilen in der letzten Stunde. tabelle ist fest, nie Nutzereingabe. */
const UNTER_GRENZE = (tabelle: "beitraege" | "antworten", user: string, max: string) =>
  `(SELECT count(*) FROM ${tabelle} WHERE user_id = ${user} AND erstellt > now() - interval '1 hour') < ${max}`;
const zuViele = () => new HttpFehler("zu_viele", "Zu viele Beiträge in kurzer Zeit, bitte später wieder");

async function entfernen(ctx: ModulKontext<BoardConfig>, id: string) {
  await db(ctx).tx(null, async (c) => {
    // Antworten anderer unter den eigenen Beiträgen gehen per Cascade mit.
    await c.query("DELETE FROM beitraege WHERE user_id = $1", [id]);
    await c.query("DELETE FROM antworten WHERE user_id = $1", [id]);
    await c.query("DELETE FROM autoren WHERE user_id = $1", [id]);
    await c.query("DELETE FROM sperren WHERE user_id = $1", [id]);
    await c.query("DELETE FROM zustimmungen WHERE user_id = $1", [id]);
  });
}

const braucheNutzer = (n: Nutzer | null): Nutzer => {
  if (!n) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return n;
};

/** Sichtbaren Beitrag lesen (Zeile mit Autor) oder 404. */
async function sichtbar(c: PoolClient, id: string, betrachter: string | null) {
  const { rows } = await c.query<BeitragZeile>(`${BEITRAG} WHERE b.id = $2 AND ${SICHTBAR}`, [betrachter, id]);
  if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Beitrag nicht gefunden");
  return rows[0];
}

const idPruefen = (s: string | undefined) => {
  const id = Uuid.safeParse(s);
  if (!id.success) throw new HttpFehler("nicht_gefunden", "Nicht gefunden");
  return id.data;
};

export default defineModul({
  name: "board",
  version: "0.1.0",
  zweck: "Schwarzes Brett: Beiträge und Antworten.",
  status: "live",
  bedarf: { ramMb: 14, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["profil"],
  nutzt: ["moderation", "orte"],
  config: BoardConfig,
  laufzeit: ["kategorien", "laufzeitTage"],
  rechte: [MODERIEREN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Brett", pfad: "/board" }] },
  events: {
    sendet: { "board.antwort": BoardAntwort, "board.gemeldet": BoardGemeldet },
    hoert: {
      // Alle Hörer sind idempotent: Upsert oder Delete.
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
      "profil.geaendert": async (d, ctx) => {
        const p = z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) }).parse(d);
        await db(ctx).tx(null, (c) => c.query(
          `INSERT INTO autoren (user_id, anzeigename, bild_medien_id, sichtbarkeit) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id) DO UPDATE SET anzeigename = $2, bild_medien_id = $3, sichtbarkeit = $4`,
          [p.id, p.anzeigename, p.bildMedienId, p.sichtbarkeit]));
      },
      // `bis` prüft jeder Hörer selbst: läuft es ab, kommt kein Event.
      "moderation.gesperrt": async (d, ctx) => {
        const s = z.object({ id: z.uuid(), bis: z.iso.datetime({ offset: true }).nullable() }).parse(d);
        await db(ctx).tx(null, (c) => c.query(
          "INSERT INTO sperren (user_id, bis) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET bis = $2", [s.id, s.bis]));
      },
      "moderation.entsperrt": async (d, ctx) => {
        const s = z.object({ id: z.uuid() }).parse(d);
        await db(ctx).tx(null, (c) => c.query("DELETE FROM sperren WHERE user_id = $1", [s.id]));
      },
    },
  },
  daten: [
    { tabelle: "beitraege", personenbezug: ["user_id", "titel", "text", "strasse", "ort_id", "ort_name"], zweck: "Austausch in der Gemeinschaft", aufbewahrung: "bis-loeschung" },
    { tabelle: "antworten", personenbezug: ["user_id", "text"], zweck: "Austausch in der Gemeinschaft", aufbewahrung: "bis-loeschung" },
    { tabelle: "autoren", personenbezug: ["user_id", "anzeigename", "bild_medien_id"], zweck: "Autor am Beitrag anzeigen (Snapshot aus profil)", aufbewahrung: "bis-loeschung" },
    { tabelle: "sperren", personenbezug: ["user_id"], zweck: "Gesperrte am Posten hindern (Snapshot aus moderation)", aufbewahrung: "bis-loeschung" },
    { tabelle: "zustimmungen", personenbezug: ["user_id", "am"], zweck: "Nachweis der Zustimmung zu öffentlichen Beiträgen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    beitraege: (await c.query(`SELECT id, kategorie, titel, text, strasse, ort_id AS "ortId", ort_name AS "ortName", sichtbarkeit, laeuft_ab AS "laeuftAb", erstellt FROM beitraege WHERE user_id = $1 ORDER BY erstellt, id`, [id])).rows,
    antworten: (await c.query(`SELECT id, beitrag_id AS "beitragId", text, erstellt FROM antworten WHERE user_id = $1 ORDER BY erstellt, id`, [id])).rows,
    zustimmung: (await c.query(`SELECT am FROM zustimmungen WHERE user_id = $1`, [id])).rows[0]?.am ?? null,
  })),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM beitraege LIMIT 1")); },
  routen: (ctx) => [
    {
      // Gäste sehen nur öffentliche Beiträge, ohne Autor-ID. Mit Sitzung alle laufenden.
      methode: "GET", pfad: "/api/board", oeffentlich: true,
      query: z.object({
        kategorie: z.string().regex(KATEGORIE).optional(),
        vor: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(20),
        ort: z.coerce.number().int().positive().optional(),
        km: z.coerce.number().int().min(1).max(20000).optional(),
      }).strict(),
      handler: async ({ query, nutzer }) => {
        const cursor = query.vor ? cursorLesen(query.vor) : null;
        const betrachter = nutzer?.id ?? null;
        if (query.km !== undefined && query.ort === undefined) throw new HttpFehler("ungueltig", "km braucht einen Ort");
        if (query.ort !== undefined && !orteAktiv(ctx.ports)) throw new HttpFehler("ungueltig", "orte nicht aktiv");
        const cfg = await ctx.einstellungen.lesen();
        // Port-Aufruf vor der Transaktion. Fällt er aus, lieber 503 als eine Liste, die nicht zur Anfrage passt.
        let stufen: Map<number, Stufe> | null = null;
        if (query.ort !== undefined) {
          try { stufen = await imUmkreis(ctx.ports, query.ort, query.km ?? cfg.umkreisKm); } catch {
            ctx.log("warn", "orte.im_umkreis fehlgeschlagen, Liste nicht möglich");
            throw new HttpFehler("ueberlastet", "Umkreissuche gerade nicht erreichbar");
          }
        }
        const rows = (await db(ctx).tx(betrachter, (c) => c.query<BeitragZeile>(
          `${BEITRAG} WHERE ${SICHTBAR} AND ($2::text IS NULL OR b.kategorie = $2)
             AND ($3::timestamptz IS NULL OR (b.erstellt, b.id) < ($3::timestamptz, $4::uuid))
             AND ($6::bigint[] IS NULL OR b.ort_id = ANY($6::bigint[]))
           ORDER BY b.erstellt DESC, b.id DESC LIMIT $5`,
          [betrachter, query.kategorie ?? null, cursor?.ts ?? null, cursor?.id ?? null, query.limit + 1, stufen ? [...stufen.keys()] : null]))).rows;
        const seite = rows.slice(0, query.limit);
        return { kategorien: cfg.kategorien, umkreisKm: cfg.umkreisKm, beitraege: seite.map((z) => beitragAussen(z, betrachter, stufen)), weiter: rows.length > query.limit ? cursorBauen(seite.at(-1)!) : null };
      },
    },
    {
      methode: "GET", pfad: "/api/board/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const id = idPruefen(params.id);
        const betrachter = nutzer?.id ?? null;
        return db(ctx).tx(betrachter, async (c) => {
          const b = await sichtbar(c, id, betrachter);
          const { rows } = await c.query<Autorzeile & { id: string; text: string; erstellt: Date }>(
            `SELECT x.id, x.user_id, x.text, x.erstellt, a.anzeigename, a.bild_medien_id, a.sichtbarkeit AS a_sicht
               FROM antworten x LEFT JOIN autoren a ON a.user_id = x.user_id
              WHERE x.beitrag_id = $2 AND (x.user_id = $1 OR NOT ${AKTIV_GESPERRT("x.user_id")})
              ORDER BY x.erstellt, x.id LIMIT 200`, [betrachter, id]);
          return {
            ...beitragAussen(b, betrachter),
            antworten: rows.map((z) => ({ id: z.id, text: z.text, erstellt: z.erstellt, autor: autor(z, betrachter), mein: z.user_id === betrachter })),
          };
        });
      },
    },
    {
      methode: "POST", pfad: "/api/board", oeffentlich: true,
      body: z.object({
        kategorie: z.string().regex(KATEGORIE),
        titel: z.string().trim().min(3).max(80),
        text: z.string().trim().min(1).max(1000),
        strasse: z.string().trim().max(80).optional(),
        ortId: z.number().int().positive().optional(),
        sichtbarkeit: z.enum(SICHT),
        zustimmung: z.boolean().optional(),
      }).strict(),
      handler: async ({ body, nutzer }) => {
        const n = braucheNutzer(nutzer);
        const cfg = await ctx.einstellungen.lesen();
        if (!cfg.kategorien.includes(body.kategorie)) throw new HttpFehler("ungueltig", "Unbekannte Kategorie");
        // Ort prüfen vor der Transaktion (kein Port-Aufruf unter Lock). Ohne geprüften Ort kein Beitrag.
        let ort: { ortId: number; name: string } | null = null;
        if (body.ortId !== undefined) {
          if (!orteAktiv(ctx.ports)) throw new HttpFehler("ungueltig", "orte nicht aktiv");
          try { ort = await ortPruefen(ctx.ports, body.ortId); } catch {
            ctx.log("warn", "orte.im_umkreis fehlgeschlagen, Ort nicht prüfbar");
            throw new HttpFehler("ueberlastet", "Ortsprüfung gerade nicht erreichbar");
          }
          if (!ort) throw new HttpFehler("ungueltig", "Unbekannter Ort");
        }
        const r = await db(ctx).tx(n.id, async (c) => {
          await pruefeSchreiben(c, "beitrag", n.id);
          if (body.sichtbarkeit === "oeffentlich") {
            const { rows } = await c.query("SELECT 1 FROM zustimmungen WHERE user_id = $1", [n.id]);
            if (!rows[0]) {
              if (body.zustimmung !== true) throw new HttpFehler("ungueltig", "zustimmung_noetig: Öffentliche Beiträge sind ohne Anmeldung lesbar, bitte zustimmen", { code: "zustimmung_noetig" });
              await c.query("INSERT INTO zustimmungen (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [n.id]);
            }
          }
          const ins = await c.query<{ id: string }>(
            `INSERT INTO beitraege (user_id, kategorie, titel, text, strasse, sichtbarkeit, laeuft_ab, ort_id, ort_name)
             SELECT $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, now() + make_interval(days => $7::int), $8::bigint, $9::text
             WHERE ${UNTER_GRENZE("beitraege", "$1::uuid", "$10::int")} RETURNING id`,
            [n.id, body.kategorie, body.titel, body.text, body.strasse || null, body.sichtbarkeit, cfg.laufzeitTage, ort?.ortId ?? null, ort?.name ?? null, cfg.beitraegeProStunde]);
          if (!ins.rows[0]) throw zuViele();
          return ins.rows[0];
        });
        return new Antwort(201, { id: r.id });
      },
    },
    {
      methode: "POST", pfad: "/api/board/:id/antwort", oeffentlich: true,
      body: z.object({ text: z.string().trim().min(1).max(1000) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const n = braucheNutzer(nutzer);
        const id = idPruefen(params.id);
        const cfg = await ctx.einstellungen.lesen();
        const r = await db(ctx).tx(n.id, async (c) => {
          await pruefeSchreiben(c, "antwort", n.id);
          const b = await sichtbar(c, id, n.id);
          const a = await c.query<{ id: string }>(
            `INSERT INTO antworten (beitrag_id, user_id, text) SELECT $1::uuid, $2::uuid, $3::text WHERE ${UNTER_GRENZE("antworten", "$2::uuid", "$4::int")} RETURNING id`,
            [id, n.id, body.text, cfg.antwortenProStunde]);
          if (!a.rows[0]) throw zuViele();
          if (b.user_id !== n.id) await ctx.events.senden(c, "board.antwort", { beitragId: id, antwortId: a.rows[0]!.id, von: n.id, an: b.user_id });
          return a.rows[0]!;
        });
        return new Antwort(201, { id: r.id });
      },
    },
    {
      // Eigener Beitrag immer; fremder nur mit board.moderieren und Grund (Audit).
      methode: "DELETE", pfad: "/api/board/:id", oeffentlich: true,
      query: z.object({ grund: z.string().trim().min(1).max(500).optional() }).strict(),
      handler: async ({ params, query, nutzer }) => {
        const n = braucheNutzer(nutzer);
        const id = idPruefen(params.id);
        await db(ctx).tx(n.id, async (c) => {
          const { rows } = await c.query<{ user_id: string }>("SELECT user_id FROM beitraege WHERE id = $1 FOR UPDATE", [id]);
          if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Beitrag nicht gefunden");
          if (rows[0].user_id !== n.id) {
            if (!n.rechte.has(MODERIEREN)) throw new HttpFehler("verboten", "Nur eigene Beiträge");
            if (!query.grund) throw new HttpFehler("ungueltig", "Grund nötig");
            await ctx.audit.log(c, { aktion: "beitrag_entfernt", ziel: id, grund: query.grund, details: { autor: rows[0].user_id } });
          }
          await c.query("DELETE FROM beitraege WHERE id = $1", [id]);
        });
        return new Antwort(204);
      },
    },
    {
      methode: "DELETE", pfad: "/api/board/antwort/:id", oeffentlich: true,
      query: z.object({ grund: z.string().trim().min(1).max(500).optional() }).strict(),
      handler: async ({ params, query, nutzer }) => {
        const n = braucheNutzer(nutzer);
        const id = idPruefen(params.id);
        await db(ctx).tx(n.id, async (c) => {
          const { rows } = await c.query<{ user_id: string }>("SELECT user_id FROM antworten WHERE id = $1 FOR UPDATE", [id]);
          if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Antwort nicht gefunden");
          if (rows[0].user_id !== n.id) {
            if (!n.rechte.has(MODERIEREN)) throw new HttpFehler("verboten", "Nur eigene Antworten");
            if (!query.grund) throw new HttpFehler("ungueltig", "Grund nötig");
            await ctx.audit.log(c, { aktion: "antwort_entfernt", ziel: id, grund: query.grund, details: { autor: rows[0].user_id } });
          }
          await c.query("DELETE FROM antworten WHERE id = $1", [id]);
        });
        return new Antwort(204);
      },
    },
    {
      // Nur mit aktiver moderation. Die Meldung selbst legt moderation per Event an.
      methode: "POST", pfad: "/api/board/:id/melden", oeffentlich: true,
      body: z.object({ grund: z.string().regex(GRUND), text: z.string().trim().max(2000).default(""), antwortId: z.uuid().optional() }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const n = braucheNutzer(nutzer);
        const gruende = ctx.ports.moderation?.gruende;
        if (!gruende) throw new HttpFehler("nicht_gefunden", "Melden ist nicht eingerichtet");
        const id = idPruefen(params.id);
        const erlaubt = z.object({ gruende: z.array(z.string()) }).parse(await gruende({}));
        if (!erlaubt.gruende.includes(body.grund)) throw new HttpFehler("ungueltig", "Unbekannter Grund");
        await db(ctx).tx(n.id, async (c) => {
          const b = await sichtbar(c, id, n.id);
          let gemeldet = b.user_id;
          if (body.antwortId) {
            const { rows } = await c.query<{ user_id: string }>("SELECT user_id FROM antworten WHERE id = $1 AND beitrag_id = $2", [body.antwortId, id]);
            if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Antwort nicht gefunden");
            gemeldet = rows[0].user_id;
          }
          if (gemeldet === n.id) throw new HttpFehler("ungueltig", "Sich selbst melden geht nicht");
          await ctx.events.senden(c, "board.gemeldet", { melderId: n.id, gemeldetId: gemeldet, beitragId: id, antwortId: body.antwortId ?? null, grund: body.grund, text: body.text });
        });
        return new Antwort(202, { gemeldet: true });
      },
    },
  ],
});
