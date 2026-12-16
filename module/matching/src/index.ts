import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { PoolClient } from "pg";
import { imUmkreis, orteAktiv, stufenRang, STUFEN, type Stufe } from "./umkreis";

/**
 * Modul `matching` (Handoff docs/kernel/module/matching.md): Entdecken/Swipen, Treffer bei gegenseitigem Like.
 * Quelle: skeletons/s4-community/backend/src/modules/core/matching (NestJS, TypeORM, Redis). Übernommen sind Deck-Größe 6
 * (`DECK_SIZE`), Pool 60 (`DECK_POOL`), Cache 300 s (`DECK_CACHE_S`), Skip-Ablauf nach 30 Tagen und das Nachprüfen
 * gecachter IDs (`stillEligible`). Das Konto und das Profil gehören anderen Modulen: hier liegen nur Konto-IDs ohne
 * Fremdschlüssel und ein Snapshot aus dem Event `profil.geaendert` (Snippet snapshot-statt-fremdschluessel).
 */

export const MatchingConfig = z.object({
  /** Karten je Abruf (S4 `DECK_SIZE` = 6). */
  deckGroesse: z.number().int().min(1).max(50).default(6),
  /** Umkreis in km, wirkt nur mit aktivem Modul `orte` (S4 `profiles.search_radius_km` Standard 20). */
  umkreisKm: z.number().int().positive().default(20),
  /** Nach so vielen Tagen kommt ein übersprungenes Profil wieder ins Deck (S4: Skips verfallen nach 30 Tagen). */
  skipTage: z.number().int().positive().default(30),
}).strict();
export type MatchingConfig = z.output<typeof MatchingConfig>;

export const Treffer = z.object({ trefferId: z.uuid(), userId: z.uuid(), mitId: z.uuid() }).strict();

const PROFIL_GEAENDERT = z.object({ id: z.uuid(), anzeigename: z.string().min(1).max(200), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) });
const GESPERRT = z.object({ id: z.uuid(), bis: z.iso.datetime({ offset: true }).nullable() });
const ID = z.object({ id: z.uuid() });

const POOL = 60;
const FENSTER = 500;
const CACHE_SEKUNDEN = 300;
const CACHE_MAX = 1000;

type Ctx = ModulKontext<MatchingConfig>;

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("matching braucht eine Datenbank");
  return ctx.db;
}

interface Karte { user_id: string; anzeigename: string; bild_medien_id: string | null; geaendert: Date; ort_id: string | null }
interface PoolEintrag { id: string; entfernung: Stufe | null }

const GESPERRT_SQL = (alias: string) =>
  `EXISTS (SELECT 1 FROM sperren s WHERE s.user_id = ${alias} AND (s.bis IS NULL OR s.bis > now()))`;

const istGesperrt = async (c: PoolClient, id: string) =>
  (await c.query(`SELECT 1 WHERE ${GESPERRT_SQL("$1::uuid")}`, [id])).rowCount === 1;

/**
 * Kandidaten für `ich`: Profil bekannt, nicht privat, nicht gesperrt, nicht geliked, kein junger Skip.
 * `ids` schränkt auf gecachte IDs ein (Nachprüfen), `orte` auf Ortsliste (Umkreis; Kandidaten ohne Ort bleiben drin).
 */
async function kandidaten(c: PoolClient, ich: string, skipTage: number, ids: string[] | null, orte: number[] | null, limit: number): Promise<Karte[]> {
  return (await c.query<Karte>(
    `SELECT k.user_id, k.anzeigename, k.bild_medien_id, k.geaendert, st.ort_id
       FROM kandidaten k LEFT JOIN standort st ON st.user_id = k.user_id
      WHERE k.user_id <> $1 AND k.sichtbarkeit <> 'privat'
        AND NOT ${GESPERRT_SQL("k.user_id")}
        AND NOT EXISTS (SELECT 1 FROM swipes w WHERE w.user_id = $1 AND w.ziel_id = k.user_id
                          AND (w.aktion = 'like' OR w.zeit > now() - make_interval(days => $2)))
        AND ($3::uuid[] IS NULL OR k.user_id = ANY($3::uuid[]))
        AND ($4::bigint[] IS NULL OR st.ort_id IS NULL OR st.ort_id = ANY($4::bigint[]))
      ORDER BY k.geaendert DESC
      LIMIT $5`,
    [ich, skipTage, ids, orte, limit])).rows;
}

async function eigenerOrt(c: PoolClient, id: string): Promise<number | null> {
  const r = (await c.query<{ ort_id: string }>("SELECT ort_id FROM standort WHERE user_id = $1", [id])).rows[0];
  return r ? Number(r.ort_id) : null;
}

/** Stufen aller Orte im Umkreis. null = kein Umkreisfilter (kein orte, kein eigener Ort, Fehler beim Port). */
async function umkreis(ctx: Ctx, ortId: number | null): Promise<Map<number, Stufe> | null> {
  if (ortId === null || !orteAktiv(ctx.ports)) return null;
  try {
    return await imUmkreis(ctx.ports, ortId, ctx.config.umkreisKm);
  } catch {
    ctx.log("warn", "orte.im_umkreis fehlgeschlagen, Deck ohne Umkreis");
    return null;
  }
}

/** Rangliste (Pool) neu berechnen: nach Entfernungsstufe, dann Aktualität. */
async function neuerPool(ctx: Ctx, c: PoolClient, ich: string, ortId: number | null): Promise<PoolEintrag[]> {
  const stufen = await umkreis(ctx, ortId);
  const zeilen = await kandidaten(c, ich, ctx.config.skipTage, null, stufen ? [...stufen.keys()] : null, FENSTER);
  const mitStufe = zeilen.map((z) => ({ id: z.user_id, entfernung: stufen && z.ort_id !== null ? (stufen.get(Number(z.ort_id)) ?? null) : null }));
  // Array.sort ist stabil: bei gleicher Stufe bleibt „geaendert DESC“ aus der Abfrage.
  return mitStufe.sort((a, b) => stufenRang(a.entfernung) - stufenRang(b.entfernung)).slice(0, POOL);
}

/** Zeitüberschreitung des Caches und Obergrenze: ältester Eintrag zuerst raus. */
function cacheSetzen(cache: Map<string, { bis: number; pool: PoolEintrag[] }>, id: string, pool: PoolEintrag[]) {
  cache.delete(id);
  cache.set(id, { bis: Date.now() + CACHE_SEKUNDEN * 1000, pool });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

async function deckHolen(ctx: Ctx, c: PoolClient, ich: string, cache: Map<string, { bis: number; pool: PoolEintrag[] }>) {
  const ortId = ctx.ports && orteAktiv(ctx.ports) ? await eigenerOrt(c, ich) : null;
  const n = ctx.config.deckGroesse;
  const gecacht = cache.get(ich);
  const nachpruefen = async (pool: PoolEintrag[]) => {
    const ok = await kandidaten(c, ich, ctx.config.skipTage, pool.map((p) => p.id), null, POOL);
    const nach = new Map(ok.map((z) => [z.user_id, z]));
    return pool.flatMap((p) => { const z = nach.get(p.id); return z ? [{ z, entfernung: p.entfernung }] : []; });
  };
  let karten = gecacht && gecacht.bis > Date.now() ? (await nachpruefen(gecacht.pool)).slice(0, n) : [];
  // Cache leer, abgelaufen oder durch Swipes/Sperren zu klein geworden: neu berechnen.
  if (karten.length < n) {
    const pool = await neuerPool(ctx, c, ich, ortId);
    cacheSetzen(cache, ich, pool);
    karten = (await nachpruefen(pool)).slice(0, n);
  }
  return {
    karten: karten.map(({ z, entfernung }) => ({ id: z.user_id, anzeigename: z.anzeigename, bildMedienId: z.bild_medien_id, entfernung })),
    ortId,
  };
}

/** Pro Paar nur ein Swipe-Vorgang gleichzeitig: sonst sähen sich zwei gleichzeitige Likes nie (READ COMMITTED). */
const paarLock = (c: PoolClient, a: string, b: string) =>
  c.query("SELECT pg_advisory_xact_lock(hashtextextended('matching.paar:' || LEAST($1::uuid, $2::uuid)::text || GREATEST($1::uuid, $2::uuid)::text, 0))", [a, b]);

async function swipen(ctx: Ctx, c: PoolClient, ich: string, ziel: string, aktion: "like" | "skip") {
  if (await istGesperrt(c, ich)) throw new HttpFehler("verboten", "Nicht erlaubt");
  const sichtbar = (await c.query(
    `SELECT 1 FROM kandidaten k WHERE k.user_id = $1 AND k.sichtbarkeit <> 'privat' AND NOT ${GESPERRT_SQL("k.user_id")}`, [ziel])).rowCount === 1;
  if (!sichtbar) throw new HttpFehler("nicht_gefunden", "Profil nicht gefunden");
  await paarLock(c, ich, ziel);
  await c.query(
    `INSERT INTO swipes (user_id, ziel_id, aktion) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, ziel_id) DO UPDATE SET aktion = EXCLUDED.aktion, zeit = now()`, [ich, ziel, aktion]);
  if (aktion === "skip") return { treffer: false, trefferId: null };
  const gegen = (await c.query("SELECT 1 FROM swipes WHERE user_id = $1 AND ziel_id = $2 AND aktion = 'like'", [ziel, ich])).rowCount === 1;
  if (!gegen) return { treffer: false, trefferId: null };
  const neu = (await c.query<{ id: string }>(
    `INSERT INTO treffer (user_a, user_b) VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid))
     ON CONFLICT (user_a, user_b) DO NOTHING RETURNING id`, [ich, ziel])).rows[0];
  if (neu) {
    // benachrichtigungen kennt je Event genau einen Empfänger: ein Event je Person.
    await ctx.events.senden(c, "matching.treffer", { trefferId: neu.id, userId: ich, mitId: ziel });
    await ctx.events.senden(c, "matching.treffer", { trefferId: neu.id, userId: ziel, mitId: ich });
    return { treffer: true, trefferId: neu.id };
  }
  const alt = (await c.query<{ id: string }>("SELECT id FROM treffer WHERE user_a = LEAST($1::uuid, $2::uuid) AND user_b = GREATEST($1::uuid, $2::uuid)", [ich, ziel])).rows[0]!;
  return { treffer: true, trefferId: alt.id };
}

async function entfernen(ctx: Ctx, id: string) {
  await db(ctx).tx(id, async (c) => {
    await c.query("DELETE FROM swipes WHERE user_id = $1 OR ziel_id = $1", [id]);
    await c.query("DELETE FROM treffer WHERE user_a = $1 OR user_b = $1", [id]);
    await c.query("DELETE FROM kandidaten WHERE user_id = $1", [id]);
    await c.query("DELETE FROM standort WHERE user_id = $1", [id]);
    await c.query("DELETE FROM sperren WHERE user_id = $1", [id]);
  });
}

export default defineModul({
  name: "matching",
  version: "0.1.0",
  zweck: "Entdecken/Swipen, gegenseitige Treffer.",
  status: "live",
  bedarf: { ramMb: 31, cpuKerne: 0.2, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["profil"],
  nutzt: ["orte"],
  config: MatchingConfig,
  rechte: [],
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    seiten: "./ui/seiten",
    navigation: [{ label: "Entdecken", pfad: "/matching" }, { label: "Treffer", pfad: "/matching/treffer" }],
  },
  events: {
    sendet: { "matching.treffer": Treffer },
    // Alle idempotent: zweimal zugestellt ändert nichts mehr.
    hoert: {
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, ID.parse(d).id); },
      "moderation.gesperrt": async (d, ctx) => {
        const s = GESPERRT.parse(d);
        await db(ctx).tx(null, (c) => c.query(
          "INSERT INTO sperren (user_id, bis) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET bis = EXCLUDED.bis", [s.id, s.bis]));
      },
      "moderation.entsperrt": async (d, ctx) => {
        const { id } = ID.parse(d);
        await db(ctx).tx(null, (c) => c.query("DELETE FROM sperren WHERE user_id = $1", [id]));
      },
      "profil.geaendert": async (d, ctx) => {
        const p = PROFIL_GEAENDERT.parse(d);
        await db(ctx).tx(null, (c) => c.query(
          `INSERT INTO kandidaten (user_id, anzeigename, bild_medien_id, sichtbarkeit) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id) DO UPDATE SET anzeigename = EXCLUDED.anzeigename, bild_medien_id = EXCLUDED.bild_medien_id,
             sichtbarkeit = EXCLUDED.sichtbarkeit, geaendert = now()`,
          [p.id, p.anzeigename, p.bildMedienId, p.sichtbarkeit]));
      },
    },
  },
  daten: [
    { tabelle: "swipes", personenbezug: ["user_id", "ziel_id"], zweck: "Treffer berechnen, Deck ohne Wiederholung", aufbewahrung: "bis-loeschung" },
    { tabelle: "treffer", personenbezug: ["user_a", "user_b"], zweck: "Gegenseitige Treffer anzeigen", aufbewahrung: "bis-loeschung" },
    { tabelle: "kandidaten", personenbezug: ["anzeigename", "bild"], zweck: "Karten im Deck anzeigen (Kopie aus profil)", aufbewahrung: "bis-loeschung" },
    { tabelle: "standort", personenbezug: ["ort"], zweck: "Umkreis im Deck", aufbewahrung: "bis-loeschung" },
    { tabelle: "sperren", personenbezug: ["user_id"], zweck: "Gesperrte nicht im Deck zeigen (Kopie aus moderation)", aufbewahrung: "bis-loeschung" },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const swipes = (await c.query<{ ziel_id: string; aktion: string; zeit: Date }>("SELECT ziel_id, aktion, zeit FROM swipes WHERE user_id = $1 ORDER BY zeit, ziel_id", [id])).rows;
    const treffer = (await c.query<{ id: string; mit: string; erstellt: Date }>(
      "SELECT id, CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS mit, erstellt FROM treffer WHERE user_a = $1 OR user_b = $1 ORDER BY erstellt, id", [id])).rows;
    const ort = await eigenerOrt(c, id);
    return {
      swipes: swipes.map((s) => ({ zielId: s.ziel_id, aktion: s.aktion, zeit: s.zeit })),
      treffer: treffer.map((t) => ({ id: t.id, mitId: t.mit, erstellt: t.erstellt })),
      standort: ort === null ? null : { ortId: ort },
    };
  }),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM swipes LIMIT 1")); },
  routen: (ctx) => {
    // Rangliste je Nutzer, nur im Prozess (Spec: Deck ohne Redis). Jeder Abruf prüft die IDs gegen die DB nach.
    const cache = new Map<string, { bis: number; pool: PoolEintrag[] }>();
    const angemeldet = (nutzer: { id: string } | null) => {
      if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
      return nutzer;
    };
    return [
      {
        methode: "GET", pfad: "/api/matching/deck", oeffentlich: true,
        handler: async ({ nutzer }) => {
          const ich = angemeldet(nutzer).id;
          return db(ctx).tx(ich, async (c) => {
            // Wer gesperrt ist, sieht nichts (und erfährt es hier nicht gesondert).
            if (await istGesperrt(c, ich)) return { karten: [], ortId: null };
            return deckHolen(ctx, c, ich, cache);
          });
        },
      },
      {
        methode: "POST", pfad: "/api/matching/swipe", oeffentlich: true,
        body: z.object({ zielId: z.uuid(), aktion: z.enum(["like", "skip"]) }).strict(),
        handler: async ({ body, nutzer }) => {
          const ich = angemeldet(nutzer).id;
          if (body.zielId === ich) throw new HttpFehler("ungueltig", "Das eigene Profil kann nicht bewertet werden");
          const r = await db(ctx).tx(ich, (c) => swipen(ctx, c, ich, body.zielId, body.aktion));
          cache.delete(ich);
          return r;
        },
      },
      {
        methode: "GET", pfad: "/api/matching/treffer", oeffentlich: true,
        handler: async ({ nutzer }) => {
          const ich = angemeldet(nutzer).id;
          const zeilen = (await db(ctx).tx(ich, (c) => c.query<{ id: string; mit: string; anzeigename: string; bild_medien_id: string | null; erstellt: Date }>(
            `SELECT t.id, k.user_id AS mit, k.anzeigename, k.bild_medien_id, t.erstellt
               FROM treffer t JOIN kandidaten k ON k.user_id = CASE WHEN t.user_a = $1 THEN t.user_b ELSE t.user_a END
              WHERE (t.user_a = $1 OR t.user_b = $1) AND k.sichtbarkeit <> 'privat' AND NOT ${GESPERRT_SQL("k.user_id")}
              ORDER BY t.erstellt DESC, t.id`, [ich]))).rows;
          return zeilen.map((z) => ({ id: z.id, mitId: z.mit, anzeigename: z.anzeigename, bildMedienId: z.bild_medien_id, erstellt: z.erstellt }));
        },
      },
      {
        methode: "PUT", pfad: "/api/matching/ort", oeffentlich: true,
        body: z.object({ ortId: z.number().int().positive().nullable() }).strict(),
        handler: async ({ body, nutzer }) => {
          const ich = angemeldet(nutzer).id;
          if (!orteAktiv(ctx.ports)) throw new HttpFehler("ungueltig", "orte nicht aktiv");
          await db(ctx).tx(ich, (c) => body.ortId === null
            ? c.query("DELETE FROM standort WHERE user_id = $1", [ich])
            : c.query("INSERT INTO standort (user_id, ort_id) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET ort_id = EXCLUDED.ort_id", [ich, body.ortId]));
          cache.delete(ich);
        },
      },
    ];
  },
});

export { STUFEN };
