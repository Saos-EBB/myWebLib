import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import { liesCsv } from "./csv";
import { entfernungsStufe, type Entfernung } from "./entfernung";

/**
 * Modul `orte`: Städte mit Mittelpunkt, Suche nach Namen und Port `im_umkreis` (PostGIS).
 * Ortsdaten sind öffentlich und ohne Personenbezug. Nutzer-Module speichern nur die `ortId`.
 * Herkunft: skeletons/s4-community/backend/src/modules/core/cities (Suche per ILIKE, größte Stadt zuerst, 10 Treffer).
 * Typ und Funktionen von PostGIS liegen im Schema public (sql/superuser.sql) und stehen darum mit `public.` im SQL.
 */

export const OrteConfig = z.object({
  /** Länder wie in der Datenquelle (heute englische Namen, z. B. `Austria`). null = alle. Filtert Import und Suche. */
  laender: z.array(z.string().min(1).max(100)).min(1).nullable().default(null),
  /** Pfad auf dem Server zu einer CSV `name,country,region,population,lat,lng,is_capital`. Ohne Pfad kein Import. */
  datenquelle: z.string().min(1).max(500).nullable().default(null),
}).strict();
export type OrteConfig = z.output<typeof OrteConfig>;
type Ctx = ModulKontext<OrteConfig>;

/** Obergrenze für die CSV-Datei (Schutz vor versehentlich falscher Datei). */
const MAX_DATEI_BYTES = 50 * 1024 * 1024;
const BLOCK = 1000;
const MAX_TREFFER = 10;

function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "orte läuft ohne DB");
  return ctx.db;
}

/** `%`, `_` und `\` aus der Eingabe sind Zeichen, keine Muster. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const SucheQuery = z.object({ q: z.string().trim().min(2).max(100), land: z.string().trim().min(1).max(100).optional() }).strict();

/** `punkt` ist eine Spalte-Ableitung: nur hier wird aus lat/lng ein Punkt gemacht (Länge zuerst). */
const UPSERT = `
  INSERT INTO ort (name, land, region, einwohner, lat, lng, hauptstadt, punkt)
  SELECT u.name, u.land, u.region, u.einwohner, round(u.lat, 6), round(u.lng, 6), u.hauptstadt,
         public.ST_SetSRID(public.ST_MakePoint(round(u.lng, 6)::float8, round(u.lat, 6)::float8), 4326)::public.geography
    FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::numeric[], $6::numeric[], $7::bool[])
         AS u(name, land, region, einwohner, lat, lng, hauptstadt)
  ON CONFLICT (land, name, lat, lng) DO UPDATE
     SET region = EXCLUDED.region, einwohner = EXCLUDED.einwohner, hauptstadt = EXCLUDED.hauptstadt
   WHERE (ort.region, ort.einwohner, ort.hauptstadt) IS DISTINCT FROM (EXCLUDED.region, EXCLUDED.einwohner, EXCLUDED.hauptstadt)
  RETURNING (xmax = 0) AS neu`;

const Punkt = z.union([
  z.object({ ortId: z.number().int().positive() }).strict(),
  z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict(),
]);
const UmkreisEin = z.object({ punkt: Punkt, km: z.number().int().min(1).max(20000), max: z.number().int().min(1).max(10000) }).strict();
type UmkreisEin = z.output<typeof UmkreisEin>;
const UmkreisAus = z.array(z.object({ ortId: z.number().int(), name: z.string(), entfernung: z.enum(["<5", "<10", "<25", "<50", ">50"]) }).strict());

const QUELLE_PUNKT = "SELECT punkt FROM ort WHERE id = $1";
const UMKREIS = (quelle: string) => `
  WITH p AS (${quelle})
  SELECT o.id, o.name, (public.ST_Distance(o.punkt, p.punkt) / 1000.0)::float8 AS km
    FROM ort o, p
   WHERE public.ST_DWithin(o.punkt, p.punkt, $${quelle === QUELLE_PUNKT ? 2 : 3}::float8 * 1000)
   ORDER BY public.ST_Distance(o.punkt, p.punkt), o.id
   LIMIT $${quelle === QUELLE_PUNKT ? 3 : 4}`;
const SQL_ORT = UMKREIS(QUELLE_PUNKT);
const SQL_LATLNG = UMKREIS("SELECT public.ST_SetSRID(public.ST_MakePoint($2::float8, $1::float8), 4326)::public.geography AS punkt");

function routen(ctx: Ctx): Route<any, any>[] {
  return [
    {
      // Öffentlich: Ortsnamen sind keine Personendaten. Antwort ohne Koordinaten, ein Ort ist nur über die ID gemeint.
      methode: "GET", pfad: "/api/orte/suche", oeffentlich: true, query: SucheQuery,
      handler: async ({ query }) => {
        const land = query.land ? [query.land] : ctx.config.laender;
        const r = await db(ctx).tx(null, (c) => c.query(
          `SELECT id, name, land, region FROM ort
            WHERE name ILIKE '%' || $1 || '%' ESCAPE '\\' AND ($2::text[] IS NULL OR land = ANY($2::text[]))
            ORDER BY einwohner DESC NULLS LAST, name, id LIMIT ${MAX_TREFFER}`,
          [likeEscape(query.q), land]));
        return r.rows.map((x) => ({ id: Number(x.id), name: x.name, land: x.land, region: x.region }));
      },
    },
    {
      methode: "GET", pfad: "/api/orte/stand", recht: "orte.verwalten",
      handler: async () => {
        const r = await db(ctx).tx(null, (c) => c.query("SELECT count(*)::int AS n FROM ort"));
        return { anzahl: r.rows[0].n as number, datenquelle: ctx.config.datenquelle !== null };
      },
    },
    {
      // Die Klasse `export` für schwere Routen setzt voraus, dass der Host ein Schott dafür hat; der Start-Host hat keins.
      methode: "POST", pfad: "/api/orte/import", recht: "orte.verwalten",
      handler: async ({ nutzer }) => {
        const pfad = ctx.config.datenquelle;
        if (!pfad) throw new HttpFehler("konflikt", "keine Datenquelle eingestellt");
        let inhalt: string;
        try {
          if ((await stat(pfad)).size > MAX_DATEI_BYTES) throw new Error("zu groß");
          inhalt = await readFile(pfad, "utf8");
        } catch {
          // Ohne Pfad in der Antwort: der Betrieb sieht ihn in der Config.
          throw new HttpFehler("konflikt", "Datenquelle nicht lesbar");
        }
        let csv: ReturnType<typeof liesCsv>;
        try { csv = liesCsv(inhalt, { laender: ctx.config.laender }); } catch (e) { throw new HttpFehler("konflikt", (e as Error).message); }
        const zahlen = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          let neu = 0;
          let aktualisiert = 0;
          for (let i = 0; i < csv.zeilen.length; i += BLOCK) {
            const b = csv.zeilen.slice(i, i + BLOCK);
            const r = await c.query(UPSERT, [b.map((x) => x.name), b.map((x) => x.land), b.map((x) => x.region), b.map((x) => x.einwohner), b.map((x) => x.lat), b.map((x) => x.lng), b.map((x) => x.hauptstadt)]);
            for (const x of r.rows) x.neu ? neu++ : aktualisiert++;
          }
          await ctx.audit.log(c, { aktion: "import", details: { neu, aktualisiert, uebersprungen: csv.uebersprungen, fehler: csv.fehlerGesamt } });
          return { neu, aktualisiert };
        });
        return { ...zahlen, uebersprungen: csv.uebersprungen, fehler: csv.fehler };
      },
    },
  ];
}

export default defineModul({
  name: "orte",
  version: "0.1.0",
  zweck: "Städte, Suche nach Namen und Umkreissuche mit PostGIS.",
  status: "live",
  bedarf: { ramMb: 4, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: OrteConfig,
  rechte: ["orte.verwalten"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: { bloecke: "./ui/bloecke", admin: "./ui/admin" },
  // Ortsdaten ohne Personenbezug: kein export/loeschen nötig.
  daten: "keine",
  ports: {
    /**
     * Orte im Umkreis eines Orts oder Punkts, sortiert nach Entfernung. Entfernung nur gerastert (Stufen), nie Meter,
     * Kilometer oder Koordinaten. Freigabe-Regeln („Stadt verbergen“) liegen beim Aufrufer.
     */
    im_umkreis: {
      ein: UmkreisEin,
      aus: UmkreisAus,
      fn: async (ein: UmkreisEin, ctx: Ctx) => {
        const p = ein.punkt;
        const r = await db(ctx).tx(null, (c) => "ortId" in p
          ? c.query(SQL_ORT, [p.ortId, ein.km, ein.max])
          : c.query(SQL_LATLNG, [p.lat, p.lng, ein.km, ein.max]));
        return r.rows.map((x): { ortId: number; name: string; entfernung: Entfernung } => ({ ortId: Number(x.id), name: x.name, entfernung: entfernungsStufe(x.km) }));
      },
    },
  },
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, async (c) => {
      await c.query("SELECT public.postgis_version()");
      await c.query("SELECT 1 FROM ort LIMIT 1");
    });
  },
});

export { entfernungsStufe, type Entfernung } from "./entfernung";
