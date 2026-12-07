import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { DateiSpeicher, type Speicher } from "./speicher";

/**
 * Modul `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung (docs/kernel/module/medien.md).
 * Schritt 1: Manifest, Tabelle, Speicher `datei`, Auslieferung. Upload + Varianten-Job kommen in Schritt 2, S3 in Schritt 3.
 * Quelle heute: skeletons/s4-community/backend/src/modules/core/media.
 */

export const MedienConfig = z.object({
  speicher: z.discriminatedUnion("art", [
    z.object({ art: z.literal("datei"), pfad: z.string().min(1) }).strict(),
  ]).default({ art: "datei", pfad: "daten/medien" }),
  /** Größte erlaubte Datei in Bytes (Standard 10 MB). */
  maxBytes: z.number().int().positive().max(100 * 1024 * 1024).default(10 * 1024 * 1024),
  /** Erlaubte Typen; erkannt wird über Magic Bytes, nicht über den Header des Browsers. */
  typen: z.array(z.enum(["image/jpeg", "image/png", "image/webp"])).min(1).default(["image/jpeg", "image/png", "image/webp"]),
}).strict();
export type MedienConfig = z.output<typeof MedienConfig>;
type Ctx = ModulKontext<MedienConfig>;

const ID = z.uuid();
const VARIANTE = z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/);

export interface Variante {
  readonly typ: string;
  readonly bytes: number;
  readonly breite?: number;
}

/** Ein Speicher je Kontext (Config ändert sich nur mit einem Neustart). */
const speicherJeCtx = new WeakMap<object, Speicher>();
export function speicher(ctx: Ctx): Speicher {
  let s = speicherJeCtx.get(ctx);
  if (!s) {
    s = new DateiSpeicher(ctx.config.speicher.pfad);
    speicherJeCtx.set(ctx, s);
  }
  return s;
}

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("medien braucht eine Datenbank");
  return ctx.db;
}

/** Löscht alle Medien einer Person: erst die Dateien, dann die Zeilen. Bricht es dazwischen ab, holt der nächste Lauf den Rest. */
async function loescheVon(personId: string, ctx: Ctx): Promise<void> {
  const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string; varianten: Record<string, Variante> }>(
    "SELECT id, varianten FROM medien WHERE besitzer = $1", [personId]));
  for (const r of rows) await speicher(ctx).loeschen(r.id, Object.keys(r.varianten));
  if (rows.length) await db(ctx).tx(null, (c) => c.query("DELETE FROM medien WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id)]));
}

export default defineModul({
  name: "medien",
  version: "0.1.0",
  zweck: "Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.",
  braucht: [],
  config: MedienConfig,
  rechte: ["medien.hochladen"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(daten);
        await loescheVon(id, ctx);
      },
    },
  },
  daten: [
    { tabelle: "medien", personenbezug: ["besitzer", "ggf. Personen auf Bildern"], zweck: "Darstellung", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => {
    const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string; typ: string; bytes: number; erstellt: Date; varianten: Record<string, Variante> }>(
      "SELECT id, typ, bytes, erstellt, varianten FROM medien WHERE besitzer = $1 ORDER BY erstellt", [personId]));
    return rows.map((r) => ({ ...r, dateien: Object.keys(r.varianten).map((v) => `/medien/${r.id}/${v}`) }));
  },
  loeschen: loescheVon,
  smoke: async (ctx) => {
    await speicher(ctx).pruefe();
    await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM medien LIMIT 1"));
  },
  routen: (ctx) => [
    {
      // Öffentlich: Medien sind zum Anzeigen da (katalog, inhalte, profil). Ausgeliefert wird nur, was als Variante
      // eingetragen ist, also nie ein ungeprüftes Original.
      methode: "GET", pfad: "/medien/:id/:variante", oeffentlich: true,
      handler: async ({ params }) => {
        const id = ID.safeParse(params.id);
        const variante = VARIANTE.safeParse(params.variante);
        if (!id.success || !variante.success) throw new HttpFehler("nicht_gefunden", "Medium nicht gefunden");
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ v: Variante | null }>(
          "SELECT varianten -> $2 AS v FROM medien WHERE id = $1", [id.data, variante.data]));
        const v = rows[0]?.v;
        const bytes = v ? await speicher(ctx).lesen(id.data, variante.data) : null;
        if (!v || !bytes) throw new HttpFehler("nicht_gefunden", "Medium nicht gefunden");
        return new Antwort(200, bytes, {
          "Content-Type": v.typ,
          // ID + Variante ändern ihren Inhalt nie.
          "Cache-Control": "public, max-age=31536000, immutable",
          // Falls doch einmal etwas Aktives durchrutscht: im Browser keine Skripte, kein Nachladen.
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Content-Disposition": "inline",
        });
      },
    },
  ],
});
