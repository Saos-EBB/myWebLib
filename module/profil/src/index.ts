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
  felder: Record<string, string>;
  sichtbarkeit: Sichtbarkeit;
  geaendert: Date;
}

const SPALTEN = "user_id, anzeigename, bild_medien_id, felder, sichtbarkeit, geaendert";

function db(ctx: ModulKontext<ProfilConfig>) {
  if (!ctx.db) throw new Error("profil braucht eine Datenbank");
  return ctx.db;
}

const aussen = (z: Zeile) => ({
  id: z.user_id, anzeigename: z.anzeigename, bildMedienId: z.bild_medien_id, felder: z.felder, sichtbarkeit: z.sichtbarkeit, geaendert: z.geaendert,
});

/** Darf `nutzer` das Profil sehen? Eigenes und Moderation immer, sonst nach Sichtbarkeit. */
export function darfSehen(p: { user_id: string; sichtbarkeit: Sichtbarkeit }, nutzer: Nutzer | null): boolean {
  if (nutzer && (nutzer.id === p.user_id || nutzer.rechte.has(MODERIEREN))) return true;
  if (p.sichtbarkeit === "oeffentlich") return true;
  return p.sichtbarkeit === "angemeldet" && nutzer !== null;
}

async function snapshot(ctx: ModulKontext<ProfilConfig>, c: PoolClient, p: Zeile) {
  await ctx.events.senden(c, "profil.geaendert", { id: p.user_id, anzeigename: p.anzeigename, bildMedienId: p.bild_medien_id, sichtbarkeit: p.sichtbarkeit });
  return aussen(p);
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
async function aendern(ctx: ModulKontext<ProfilConfig>, c: PoolClient, id: string, w: { anzeigename?: string; felder?: Record<string, string>; sichtbarkeit?: Sichtbarkeit }) {
  const { rows } = await c.query<Zeile>(
    `UPDATE profile SET
       anzeigename  = COALESCE($2, anzeigename),
       felder       = COALESCE($3::jsonb, felder),
       sichtbarkeit = COALESCE($4, sichtbarkeit),
       geaendert    = now()
     WHERE user_id = $1
     RETURNING ${SPALTEN}`,
    [id, w.anzeigename ?? null, w.felder ? JSON.stringify(w.felder) : null, w.sichtbarkeit ?? null]);
  return rows[0] ? snapshot(ctx, c, rows[0]) : null;
}

export default defineModul({
  name: "profil",
  version: "0.1.0",
  zweck: "Öffentliches Profil zum Konto: Anzeigename, Bild, Texte, Sichtbarkeit.",
  braucht: [],
  // nutzt: medien, orte (laut Handoff). Der Kernel lehnt unbekannte Namen in `nutzt` ab, darum erst, wenn es die Module gibt.
  config: ProfilConfig,
  rechte: [MODERIEREN],
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  events: {
    sendet: { "profil.geaendert": ProfilGeaendert },
    hoert: {
      // Idempotent: zweimal zugestellt löscht beim zweiten Mal nichts mehr.
      "konto.geloescht": async (d, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(d);
        await db(ctx).tx(null, (c) => c.query("DELETE FROM profile WHERE user_id = $1", [id]));
      },
    },
  },
  daten: [
    { tabelle: "profile", personenbezug: ["anzeigename", "bild", "freitext", "ort"], zweck: "Darstellung in der Community", aufbewahrung: "bis-loeschung" },
  ],
  // Pflicht laut Manifest, sobald `daten` gesetzt ist. Angebunden an Auskunft/Löschung wird es mit k06.
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const { rows } = await c.query<Zeile>(`SELECT ${SPALTEN} FROM profile WHERE user_id = $1`, [id]);
    return { profil: rows[0] ? aussen(rows[0]) : null };
  }),
  loeschen: async (id, ctx) => { await db(ctx).tx(id, (c) => c.query("DELETE FROM profile WHERE user_id = $1", [id])); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM profile LIMIT 1")); },
  routen: (ctx) => [
    {
      // Öffentlich, weil die Sichtbarkeit am Profil hängt. Nicht sichtbar und nicht vorhanden sehen gleich aus (404).
      methode: "GET", pfad: "/api/profil/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
        const { rows } = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query<Zeile>(`SELECT ${SPALTEN} FROM profile WHERE user_id = $1`, [id.data]));
        const p = rows[0];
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
      // Moderation: fremdes Profil ändern (z. B. beleidigenden Namen ersetzen). Grund geht ins Log, mit k07 ins Audit-Log.
      methode: "PUT", pfad: "/api/profil/:id", recht: MODERIEREN,
      body: z.object({ anzeigename: Anzeigename.optional(), felder: Felder.optional(), sichtbarkeit: z.enum(SICHTBARKEIT).optional(), grund: z.string().trim().min(1).max(500) }).strict(),
      handler: async ({ params, body, nutzer, log }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
        const { grund, ...werte } = body;
        return db(ctx).tx(nutzer!.id, async (c) => {
          const p = await aendern(ctx, c, id.data, werte);
          if (!p) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
          log("info", "profil.moderieren: Profil geändert", { profil: id.data, von: nutzer!.id, felder: Object.keys(werte), grund });
          return p;
        });
      },
    },
  ],
});
