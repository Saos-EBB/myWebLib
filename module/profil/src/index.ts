import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `profil` (Handoff docs/kernel/module/profil.md): öffentliches Profil zum Konto.
 * Das Konto gehört dem Kernel; hier liegen nur Anzeigename, Bild-ID, freie Felder und Sichtbarkeit zur Konto-ID.
 * Andere Module bekommen Profile nicht per Import oder Port, sondern als Snapshot im Event `profil.geaendert`
 * (Reusable snapshot-statt-fremdschluessel).
 */

export const MODERIEREN = "profil.moderieren";
export const SICHTBARKEIT = ["oeffentlich", "angemeldet", "privat"] as const;
export type Sichtbarkeit = (typeof SICHTBARKEIT)[number];

const FELD = /^[a-z][a-z0-9_]{0,29}$/;
const Felder = z.record(z.string().regex(FELD, "Feldname a-z 0-9 _"), z.string().trim().max(2000))
  .refine((f) => Object.keys(f).length <= 30, "höchstens 30 Felder");

export const ProfilConfig = z.object({
  /** Sichtbarkeit neuer Profile, wenn der Nutzer keine wählt. */
  sichtbarkeit: z.enum(SICHTBARKEIT).default("angemeldet"),
  /** Schlüssel in `felder`, die beim eigenen Speichern nicht leer sein dürfen. Anzeigename ist immer Pflicht. */
  pflichtfelder: z.array(z.string().regex(FELD)).default([]),
}).strict();
export type ProfilConfig = z.output<typeof ProfilConfig>;

const Anzeigename = z.string().trim().min(1).max(60);
const Uuid = z.uuid();

/** Snapshot für andere Module: genug zum Anzeigen, ohne das Profil abzufragen. */
export const ProfilGeaendert = z.object({
  id: z.uuid(),
  anzeigename: z.string(),
  bildMedienId: z.uuid().nullable(),
  sichtbarkeit: z.enum(SICHTBARKEIT),
}).strict();

interface Zeile {
  user_id: string;
  anzeigename: string;
  bild_medien_id: string | null;
  /** Variantennamen des Bildes aus medien.hochgeladen (nur mit JOIN gefüllt). */
  bild_varianten?: string[] | null;
  felder: Record<string, string>;
  sichtbarkeit: Sichtbarkeit;
  geaendert: Date;
}

const SPALTEN = "user_id, anzeigename, bild_medien_id, felder, sichtbarkeit, geaendert";
/** Profil mit Bild-Varianten (profile p, bilder b). */
const MIT_BILD = `SELECT p.user_id, p.anzeigename, p.bild_medien_id, p.felder, p.sichtbarkeit, p.geaendert, b.varianten AS bild_varianten
  FROM profile p LEFT JOIN bilder b ON b.medien_id = p.bild_medien_id`;

/** Bild zum Anzeigen: Variante → URL der öffentlichen medien-Route. */
function bild(z: Zeile) {
  if (!z.bild_medien_id || !z.bild_varianten) return null;
  return { id: z.bild_medien_id, varianten: Object.fromEntries(z.bild_varianten.map((v) => [v, `/medien/${z.bild_medien_id}/${v}`])) };
}

function db(ctx: ModulKontext<ProfilConfig>) {
  if (!ctx.db) throw new Error("profil braucht eine Datenbank");
  return ctx.db;
}

const aussen = (z: Zeile) => ({
  id: z.user_id, anzeigename: z.anzeigename, bildMedienId: z.bild_medien_id, bild: bild(z), felder: z.felder, sichtbarkeit: z.sichtbarkeit, geaendert: z.geaendert,
});

async function lesen(c: PoolClient, id: string): Promise<Zeile | undefined> {
  return (await c.query<Zeile>(`${MIT_BILD} WHERE p.user_id = $1`, [id])).rows[0];
}

/** Darf `nutzer` das Profil sehen? Eigenes und Moderation immer, sonst nach Sichtbarkeit. */
export function darfSehen(p: { user_id: string; sichtbarkeit: Sichtbarkeit }, nutzer: Nutzer | null): boolean {
  if (nutzer && (nutzer.id === p.user_id || nutzer.rechte.has(MODERIEREN))) return true;
  if (p.sichtbarkeit === "oeffentlich") return true;
  return p.sichtbarkeit === "angemeldet" && nutzer !== null;
}

async function snapshot(ctx: ModulKontext<ProfilConfig>, c: PoolClient, p: Zeile) {
  await ctx.events.senden(c, "profil.geaendert", { id: p.user_id, anzeigename: p.anzeigename, bildMedienId: p.bild_medien_id, sichtbarkeit: p.sichtbarkeit });
  return aussen((await lesen(c, p.user_id))!);
}

/**
 * Bild setzen (null = entfernen). Ist das Medium schon über medien.hochgeladen bekannt, gilt nur das eigene.
 * Sonst wird es vorgemerkt: die Varianten laufen bei medien als Job, der Hörer setzt das Bild, sobald das Event
 * mit passendem Besitzer kommt. Ein fremdes Medium vorzumerken bringt nichts, der Hörer prüft den Besitzer.
 */
async function bildSetzen(ctx: ModulKontext<ProfilConfig>, c: PoolClient, id: string, medienId: string | null) {
  const { rows: b } = medienId ? await c.query<{ besitzer: string }>("SELECT besitzer FROM bilder WHERE medien_id = $1", [medienId]) : { rows: [] };
  if (b[0] && b[0].besitzer !== id) throw new HttpFehler("ungueltig", "Bild gehört jemand anderem");
  const sofort = medienId === null || b[0] !== undefined;
  const { rows } = await c.query<Zeile>(
    sofort
      ? `UPDATE profile SET bild_medien_id = $2, bild_wartet = NULL, geaendert = now() WHERE user_id = $1 RETURNING ${SPALTEN}`
      : `UPDATE profile SET bild_wartet = $2 WHERE user_id = $1 RETURNING ${SPALTEN}`,
    [id, medienId]);
  if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Erst ein Profil anlegen");
  return { wartet: !sofort, profil: sofort ? await snapshot(ctx, c, rows[0]) : aussen((await lesen(c, id))!) };
}

/** Eigenes Profil: anlegen oder ersetzen. Nicht genannte Felder bleiben. */
async function speichern(ctx: ModulKontext<ProfilConfig>, c: PoolClient, id: string, w: { anzeigename: string; felder?: Record<string, string>; sichtbarkeit?: Sichtbarkeit }) {
  const { rows } = await c.query<Zeile>(
    `INSERT INTO profile (user_id, anzeigename, felder, sichtbarkeit) VALUES ($1, $2, COALESCE($3::jsonb, '{}'), COALESCE($4, $5))
     ON CONFLICT (user_id) DO UPDATE SET
       anzeigename  = $2,
       felder       = COALESCE($3::jsonb, profile.felder),
       sichtbarkeit = COALESCE($4, profile.sichtbarkeit),
       geaendert    = now()
     RETURNING ${SPALTEN}`,
    [id, w.anzeigename, w.felder ? JSON.stringify(w.felder) : null, w.sichtbarkeit ?? null, ctx.config.sichtbarkeit]);
  return snapshot(ctx, c, rows[0]!);
}

/** Moderation: nur ein vorhandenes Profil ändern, nie eins anlegen. null = kein Profil. */
async function aendern(ctx: ModulKontext<ProfilConfig>, c: PoolClient, id: string, w: { anzeigename?: string; felder?: Record<string, string>; sichtbarkeit?: Sichtbarkeit; bild?: null }) {
  const { rows } = await c.query<Zeile>(
    `UPDATE profile SET
       anzeigename  = COALESCE($2, anzeigename),
       felder       = COALESCE($3::jsonb, felder),
       sichtbarkeit = COALESCE($4, sichtbarkeit),
       bild_medien_id = CASE WHEN $5::boolean THEN NULL ELSE bild_medien_id END,
       bild_wartet    = CASE WHEN $5::boolean THEN NULL ELSE bild_wartet END,
       geaendert    = now()
     WHERE user_id = $1
     RETURNING ${SPALTEN}`,
    [id, w.anzeigename ?? null, w.felder ? JSON.stringify(w.felder) : null, w.sichtbarkeit ?? null, w.bild === null]);
  return rows[0] ? snapshot(ctx, c, rows[0]) : null;
}

export default defineModul({
  name: "profil",
  version: "0.1.0",
  zweck: "Öffentliches Profil zum Konto: Anzeigename, Bild, Texte, Sichtbarkeit.",
  status: "live",
  bedarf: { ramMb: 5, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  // orte (live): profil trägt es in nutzt ein, wenn es den Ort braucht.
  nutzt: ["medien"],
  config: ProfilConfig,
  rechte: [MODERIEREN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Profil", pfad: "/profil/bearbeiten" }] },
  events: {
    sendet: { "profil.geaendert": ProfilGeaendert },
    hoert: {
      // Idempotent: zweimal zugestellt löscht beim zweiten Mal nichts mehr.
      "konto.geloescht": async (d, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("DELETE FROM profile WHERE user_id = $1", [id]);
          await c.query("DELETE FROM bilder WHERE besitzer = $1", [id]);
        });
      },
      // Medium weg: Verweis leeren, Snapshot weg. Doppelt zugestellt ändert nichts mehr.
      "medien.geloescht": async (d, ctx) => {
        const m = z.object({ id: z.uuid(), besitzer: z.uuid() }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("DELETE FROM bilder WHERE medien_id = $1", [m.id]);
          await c.query("UPDATE profile SET bild_wartet = NULL WHERE bild_wartet = $1", [m.id]);
          const { rows } = await c.query<Zeile>(
            `UPDATE profile SET bild_medien_id = NULL, geaendert = now() WHERE bild_medien_id = $1 RETURNING ${SPALTEN}`, [m.id]);
          for (const p of rows) await snapshot(ctx, c, p);
        });
      },
      // Snapshot merken; ein vorgemerktes Bild des Besitzers jetzt setzen. Doppelt zugestellt ändert nichts mehr.
      "medien.hochgeladen": async (d, ctx) => {
        const m = z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("INSERT INTO bilder (medien_id, besitzer, varianten) VALUES ($1, $2, $3) ON CONFLICT (medien_id) DO NOTHING", [m.id, m.besitzer, m.varianten]);
          const { rows } = await c.query<Zeile>(
            `UPDATE profile SET bild_medien_id = $2, bild_wartet = NULL, geaendert = now() WHERE user_id = $1 AND bild_wartet = $2 RETURNING ${SPALTEN}`,
            [m.besitzer, m.id]);
          if (rows[0]) await snapshot(ctx, c, rows[0]);
        });
      },
    },
  },
  daten: [
    { tabelle: "profile", personenbezug: ["anzeigename", "bild", "freitext", "ort"], zweck: "Darstellung in der Community", aufbewahrung: "bis-loeschung" },
    { tabelle: "bilder", personenbezug: ["besitzer"], zweck: "Prüfen, wem ein Profilbild gehört", aufbewahrung: "bis-loeschung" },
  ],
  // Pflicht laut Manifest, sobald `daten` gesetzt ist. Angebunden an Auskunft/Löschung wird es mit k06.
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const p = await lesen(c, id);
    const { rows: b } = await c.query<{ medien_id: string }>("SELECT medien_id FROM bilder WHERE besitzer = $1 ORDER BY medien_id", [id]);
    return { profil: p ? aussen(p) : null, bilder: b.map((r) => r.medien_id) };
  }),
  loeschen: async (id, ctx) => {
    await db(ctx).tx(id, async (c) => {
      await c.query("DELETE FROM profile WHERE user_id = $1", [id]);
      await c.query("DELETE FROM bilder WHERE besitzer = $1", [id]);
    });
  },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM profile LIMIT 1")); },
  routen: (ctx) => [
    {
      // Öffentlich, weil die Sichtbarkeit am Profil hängt. Nicht sichtbar und nicht vorhanden sehen gleich aus (404).
      methode: "GET", pfad: "/api/profil/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
        const p = await db(ctx).tx(nutzer?.id ?? null, (c) => lesen(c, id.data));
        if (!p || !darfSehen(p, nutzer)) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
        return aussen(p);
      },
    },
    {
      // Eigenes Profil anlegen oder ändern. Kein Recht nötig, nur eine Sitzung.
      methode: "PUT", pfad: "/api/profil", oeffentlich: true,
      body: z.object({ anzeigename: Anzeigename, felder: Felder.optional(), sichtbarkeit: z.enum(SICHTBARKEIT).optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const fehlt = ctx.config.pflichtfelder.filter((f) => !body.felder?.[f]);
        if (fehlt.length) throw new HttpFehler("ungueltig", `Pflichtfelder fehlen: ${fehlt.join(", ")}`);
        return db(ctx).tx(nutzer.id, (c) => speichern(ctx, c, nutzer.id, body));
      },
    },
    {
      // Eigenes Profilbild: Medium vorher per POST /api/medien hochladen. 200 { wartet, profil }.
      methode: "PUT", pfad: "/api/profil/bild", oeffentlich: true,
      body: z.object({ medienId: Uuid.nullable() }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        return db(ctx).tx(nutzer.id, (c) => bildSetzen(ctx, c, nutzer.id, body.medienId));
      },
    },
    {
      // Moderation: fremdes Profil ändern (z. B. beleidigenden Namen ersetzen). Grund und geänderte Felder ins Audit-Log (k07).
      methode: "PUT", pfad: "/api/profil/:id", recht: MODERIEREN,
      // `bild: null` entfernt das Bild (das Medium selbst bleibt bei medien).
      body: z.object({ anzeigename: Anzeigename.optional(), felder: Felder.optional(), sichtbarkeit: z.enum(SICHTBARKEIT).optional(), bild: z.null().optional(), grund: z.string().trim().min(1).max(500) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
        const { grund, ...werte } = body;
        return db(ctx).tx(nutzer!.id, async (c) => {
          const p = await aendern(ctx, c, id.data, werte);
          if (!p) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
          await ctx.audit.log(c, { aktion: "moderiert", ziel: id.data, grund, details: { felder: Object.keys(werte) } });
          return p;
        });
      },
    },
  ],
});
