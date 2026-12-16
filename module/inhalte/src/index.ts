import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import { BLOCK_TYPEN, bloeckeSchema, type Block, type BlockTyp } from "./bloecke";
import { suchtext } from "./suchtext";

/**
 * Modul `inhalte`: Seiten aus Blöcken (Handoff docs/kernel/module/inhalte.md).
 * Schritt 1: Manifest, Tabelle `seiten`, Block-Schemas, Speichern und Admin-Lesen. Speichern steht im Audit (k07).
 * Öffentliches Lesen, SSR und Sitemap kommen mit Schritt 2.
 */

export const PFAD = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const InhalteConfig = z.object({
  /** Pfad der Seite, die unter `/` erscheint. */
  startseite: z.string().regex(PFAD).default("start"),
  /** Block-Typen, die der Mandant nutzen darf. Andere werden beim Speichern abgelehnt. */
  bloecke: z.array(z.enum(BLOCK_TYPEN as [BlockTyp, ...BlockTyp[]])).min(1).default(BLOCK_TYPEN),
}).strict();
export type InhalteConfig = z.output<typeof InhalteConfig>;

export interface Seite {
  readonly pfad: string;
  readonly titel: string;
  readonly beschreibung: string;
  readonly bloecke: Block[];
  readonly veroeffentlicht: boolean;
  readonly version: number;
  readonly geaendert: string;
}

const SeiteGeaendert = z.object({ pfad: z.string(), version: z.number().int(), veroeffentlicht: z.boolean() }).strict();

const SPALTEN = "pfad, titel, beschreibung, bloecke, veroeffentlicht, version, geaendert";
const zeile = (r: Record<string, unknown>): Seite => ({ ...(r as unknown as Seite), geaendert: (r.geaendert as Date).toISOString() });

function db(ctx: ModulKontext<InhalteConfig>) {
  if (!ctx.db) throw new HttpFehler("intern", "inhalte läuft ohne DB");
  return ctx.db;
}

/** Port `suchindex` (Vertrag: module/suche/AGENTS.md): veröffentlichte Seiten als Suchtext, mit `id` eine, sonst seitenweise alle. */
const SuchEin = z.object({ id: z.string().min(1).max(200).optional(), nach: z.string().min(1).max(200).optional() }).strict();
const SuchEintrag = z.object({
  refId: z.string().min(1).max(200), titel: z.string(), text: z.string(), pfad: z.string(),
  sichtbarkeit: z.literal("oeffentlich"), besitzer: z.null(),
});
const SuchAus = z.object({ eintraege: z.array(SuchEintrag).max(500), weiter: z.string().nullable() });
const SUCH_SEITE = 200;

function pfadAus(params: Readonly<Record<string, string>>): string {
  const p = params.pfad ?? "";
  if (!PFAD.test(p)) throw new HttpFehler("ungueltig", "Pfad nur a-z 0-9 -, höchstens 80 Zeichen");
  return p;
}

function routen(ctx: ModulKontext<InhalteConfig>): Route<any, any>[] {
  const SeiteBody = z.object({
    titel: z.string().trim().min(1).max(200),
    beschreibung: z.string().trim().max(300).default(""),
    bloecke: bloeckeSchema(ctx.config.bloecke),
    veroeffentlicht: z.boolean().default(false),
  }).strict();

  return [
    {
      methode: "GET", pfad: "/api/inhalte/admin/seiten", recht: "inhalte.bearbeiten",
      handler: async () => {
        const r = await db(ctx).tx(null, (c) => c.query("SELECT pfad, titel, veroeffentlicht, version, geaendert FROM seiten ORDER BY pfad"));
        return { startseite: ctx.config.startseite, seiten: r.rows.map((x) => ({ ...x, geaendert: (x.geaendert as Date).toISOString() })) };
      },
    },
    {
      methode: "GET", pfad: "/api/inhalte/admin/seiten/:pfad", recht: "inhalte.bearbeiten",
      handler: async ({ params }) => {
        const pfad = pfadAus(params);
        const r = await db(ctx).tx(null, (c) => c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1`, [pfad]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Seite gibt es nicht");
        return zeile(r.rows[0]);
      },
    },
    {
      methode: "PUT", pfad: "/api/inhalte/seiten/:pfad", recht: "inhalte.bearbeiten", body: SeiteBody,
      handler: async ({ params, body, nutzer }) => {
        const pfad = pfadAus(params);
        const b = body as z.output<typeof SeiteBody>;
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query(
            `INSERT INTO seiten (pfad, titel, beschreibung, bloecke, veroeffentlicht) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (pfad) DO UPDATE SET titel = EXCLUDED.titel, beschreibung = EXCLUDED.beschreibung,
               bloecke = EXCLUDED.bloecke, veroeffentlicht = EXCLUDED.veroeffentlicht,
               version = seiten.version + 1, geaendert = now()
             RETURNING ${SPALTEN}`,
            [pfad, b.titel, b.beschreibung, JSON.stringify(b.bloecke), b.veroeffentlicht],
          );
          const s = zeile(r.rows[0]);
          await ctx.events.senden(c, "inhalte.seite_geaendert", { pfad, version: s.version, veroeffentlicht: s.veroeffentlicht });
          await ctx.audit.log(c, { aktion: "seite_gespeichert", ziel: pfad, details: { version: s.version, veroeffentlicht: s.veroeffentlicht } });
          return s;
        });
      },
    },
  ];
}

export default defineModul({
  name: "inhalte",
  version: "0.1.0",
  zweck: "Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne.",
  status: "live",
  bedarf: { ramMb: 2, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-11", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.6-200.fc44.x86_64" },
  braucht: [],
  // nutzt: ["medien"] kommt, sobald medien gebaut ist: der Kernel lehnt unbekannte Namen in nutzt ab.
  config: InhalteConfig,
  rechte: ["inhalte.bearbeiten"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: { bloecke: "./ui/bloecke" },
  ports: {
    suchindex: {
      ein: SuchEin,
      aus: SuchAus,
      fn: async ({ id, nach }: z.output<typeof SuchEin>, ctx) => {
        // Gespeicherte Blöcke sind beim Speichern geprüft; ein Eintrag, der nicht mehr lesbar ist, bleibt draußen.
        const r = await db(ctx).tx(null, (c) => id !== undefined
          ? c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1 AND veroeffentlicht`, [id])
          : c.query(`SELECT ${SPALTEN} FROM seiten WHERE veroeffentlicht AND ($1::text IS NULL OR pfad > $1) ORDER BY pfad LIMIT $2`, [nach ?? null, SUCH_SEITE + 1]));
        const mehr = id === undefined && r.rows.length > SUCH_SEITE;
        const seiten = r.rows.slice(0, SUCH_SEITE).map(zeile);
        return {
          eintraege: seiten.map((s) => ({ refId: s.pfad, titel: s.titel, text: [s.beschreibung, suchtext(s.bloecke)].filter(Boolean).join("\n"), pfad: `/${s.pfad}`, sichtbarkeit: "oeffentlich" as const, besitzer: null })),
          weiter: mehr ? seiten[seiten.length - 1]!.pfad : null,
        };
      },
    },
  },
  events: { sendet: { "inhalte.seite_geaendert": SeiteGeaendert } },
  // Seiten enthalten keine Personendaten (Handoff): kein export/loeschen nötig.
  daten: "keine",
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM seiten LIMIT 1"));
  },
});

export { suchtext } from "./suchtext";
export { BLOCK_SCHEMAS, BLOCK_TYPEN, bloeckeSchema, type Block, type BlockTyp } from "./bloecke";
