import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { erkenneTyp } from "./pruefung";
import { DateiSpeicher, type Speicher } from "./speicher";
import { erzeugeVarianten } from "./varianten";

/**
 * Modul `medien`: Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung (docs/kernel/module/medien.md).
 * Ablauf: POST /api/medien prüft die Bytes und legt das Original unter der Variante `original` ab (nie ausgeliefert),
 * der Job `varianten` erzeugt WebP-Varianten, trägt sie ein, löscht das Original (EXIF) und sendet `medien.hochgeladen`.
 * Quelle heute: skeletons/s4-community/backend/src/modules/core/media.
 */

const TYPEN = ["image/jpeg", "image/png", "image/webp"] as const;
const VARIANTEN_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const ORIGINAL = "original";

export const MedienConfig = z.object({
  speicher: z.discriminatedUnion("art", [
    z.object({ art: z.literal("datei"), pfad: z.string().min(1) }).strict(),
  ]).default({ art: "datei", pfad: "daten/medien" }),
  /** Größte erlaubte Datei in Bytes (Standard 10 MB). */
  maxBytes: z.number().int().positive().max(100 * 1024 * 1024).default(10 * 1024 * 1024),
  /** Erlaubte Typen; erkannt wird über Magic Bytes, nicht über den Header des Browsers. */
  typen: z.array(z.enum(TYPEN)).min(1).default([...TYPEN]),
  /** Name → größte Breite in Pixeln. Jede Variante ist WebP. */
  varianten: z.record(z.string().regex(VARIANTEN_NAME).refine((n) => n !== ORIGINAL, "Name 'original' ist reserviert"), z.number().int().min(16).max(4000))
    .refine((v) => Object.keys(v).length > 0, "mindestens eine Variante")
    .default({ klein: 320, mittel: 800, gross: 1600 }),
}).strict();
export type MedienConfig = z.output<typeof MedienConfig>;
type Ctx = ModulKontext<MedienConfig>;

const ID = z.uuid();
const VARIANTE = z.string().regex(VARIANTEN_NAME);

export interface Variante {
  readonly typ: string;
  readonly bytes: number;
  readonly breite?: number;
  readonly hoehe?: number;
}

interface Zeile {
  readonly id: string;
  readonly besitzer: string;
  readonly typ: string;
  readonly bytes: number;
  readonly status: "wartet" | "fertig" | "fehler";
  readonly varianten: Record<string, Variante>;
  readonly erstellt: Date;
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

/** Dateien zuerst, dann die Zeilen: bricht es dazwischen ab, holt der nächste Lauf den Rest (idempotent). */
async function loescheMedien(rows: readonly Pick<Zeile, "id" | "varianten">[], ctx: Ctx): Promise<void> {
  for (const r of rows) await speicher(ctx).loeschen(r.id, [ORIGINAL, ...Object.keys(r.varianten)]);
  if (!rows.length) return;
  // Event je tatsächlich gelöschter Zeile in derselben tx: Hörer (z. B. profil) räumen ihre Verweise weg. Läuft
  // das Löschen zweimal (Wiederholung), gibt es keine Zeile mehr und kein zweites Event.
  await db(ctx).tx(null, async (c) => {
    const del = await c.query<{ id: string; besitzer: string }>("DELETE FROM medien WHERE id = ANY($1::uuid[]) RETURNING id, besitzer", [rows.map((r) => r.id)]);
    for (const r of del.rows) await ctx.events.senden(c, "medien.geloescht", { id: r.id, besitzer: r.besitzer });
  });
}

async function loescheVon(personId: string, ctx: Ctx): Promise<void> {
  const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT id, varianten FROM medien WHERE besitzer = $1", [personId]));
  await loescheMedien(rows, ctx);
}

/** Medium des angemeldeten Nutzers, sonst 404 (auch bei fremden: wer es nicht besitzt, erfährt nicht, dass es existiert). */
async function eigenes(ctx: Ctx, idRoh: string | undefined, nutzerId: string): Promise<Zeile> {
  const id = ID.safeParse(idRoh);
  if (id.success) {
    const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM medien WHERE id = $1 AND besitzer = $2", [id.data, nutzerId]));
    if (rows[0]) return rows[0];
  }
  throw new HttpFehler("nicht_gefunden", "Medium nicht gefunden");
}

const status = (z: Zeile) => ({ id: z.id, typ: z.typ, bytes: z.bytes, status: z.status, varianten: z.varianten, erstellt: z.erstellt });

export default defineModul({
  name: "medien",
  version: "0.1.0",
  zweck: "Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.",
  status: "live",
  bedarf: { ramMb: 14, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: MedienConfig,
  rechte: ["medien.hochladen"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    sendet: {
      // Erst wenn die Varianten fertig sind: Hörer können das Medium sofort anzeigen.
      "medien.hochgeladen": z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }),
      // Medium samt Dateien weg (Besitzer löscht, Konto gelöscht). Danach liefert /medien/<id>/… 404.
      "medien.geloescht": z.object({ id: z.uuid(), besitzer: z.uuid() }),
    },
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(daten);
        await loescheVon(id, ctx);
      },
    },
  },
  jobs: {
    varianten: {
      versuche: 3,
      handler: async (daten, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(daten);
        const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM medien WHERE id = $1", [id]));
        const m = rows[0];
        if (!m || m.status !== "wartet") return; // schon erledigt oder gelöscht
        const original = await speicher(ctx).lesen(id, ORIGINAL);
        let fertig: Awaited<ReturnType<typeof erzeugeVarianten>> | null = null;
        if (original) {
          try {
            fertig = await erzeugeVarianten(original, ctx.config.varianten);
          } catch (e) {
            ctx.log("warn", "medien: Bild nicht verarbeitbar", { id, fehler: (e as Error).message });
          }
        }
        if (!fertig) {
          // Kaputt oder zu groß: dasselbe Bild scheitert wieder, also kein neuer Versuch. Original sofort weg.
          await db(ctx).tx(null, (c) => c.query("UPDATE medien SET status = 'fehler' WHERE id = $1 AND status = 'wartet'", [id]));
          await speicher(ctx).loeschen(id, [ORIGINAL]);
          return;
        }
        for (const v of fertig) await speicher(ctx).schreiben(id, v.name, v.bytes);
        const varianten = Object.fromEntries(fertig.map((v) => [v.name, { typ: "image/webp", bytes: v.bytes.length, breite: v.breite, hoehe: v.hoehe }]));
        await db(ctx).tx(m.besitzer, async (c) => {
          const r = await c.query("UPDATE medien SET status = 'fertig', varianten = $2 WHERE id = $1 AND status = 'wartet'", [id, JSON.stringify(varianten)]);
          if (r.rowCount) await ctx.events.senden(c, "medien.hochgeladen", { id, besitzer: m.besitzer, varianten: Object.keys(varianten) });
        });
        await speicher(ctx).loeschen(id, [ORIGINAL]);
      },
    },
    // Netz, falls nach dem Upload das Einreihen des Jobs scheiterte. schluessel + short: kein Doppel, solange einer wartet.
    nachholen: {
      cron: "*/10 * * * *",
      policy: "short",
      handler: async (_d, ctx) => {
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string }>(
          "SELECT id FROM medien WHERE status = 'wartet' AND erstellt < now() - interval '5 minutes' LIMIT 100"));
        for (const r of rows) await ctx.jobs.senden("varianten", { id: r.id });
      },
    },
  },
  daten: [
    { tabelle: "medien", personenbezug: ["besitzer", "ggf. Personen auf Bildern"], zweck: "Darstellung", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => {
    const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM medien WHERE besitzer = $1 ORDER BY erstellt", [personId]));
    return rows.map((r) => ({ ...status(r), dateien: Object.keys(r.varianten).map((v) => `/medien/${r.id}/${v}`) }));
  },
  loeschen: loescheVon,
  smoke: async (ctx) => {
    await speicher(ctx).pruefe();
    await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM medien LIMIT 1"));
  },
  routen: (ctx) => [
    {
      // Der Browser schickt die Datei direkt als Body (fetch(url, { body: file })). Der Content-Type ist nur ein Hinweis,
      // entscheidend sind die Magic Bytes.
      methode: "POST", pfad: "/api/medien", recht: "medien.hochladen",
      roh: { maxBytes: ctx.config.maxBytes, typen: [...ctx.config.typen] },
      handler: async ({ body, nutzer }) => {
        const bytes = body as Buffer;
        const typ = erkenneTyp(bytes);
        if (!typ || !ctx.config.typen.includes(typ)) throw new HttpFehler("ungueltig", `Kein erlaubtes Bild (${ctx.config.typen.join(", ")})`);
        const id = randomUUID();
        await speicher(ctx).schreiben(id, ORIGINAL, bytes);
        try {
          await db(ctx).tx(nutzer!.id, (c) => c.query("INSERT INTO medien (id, besitzer, typ, bytes) VALUES ($1, $2, $3, $4)", [id, nutzer!.id, typ, bytes.length]));
        } catch (e) {
          await speicher(ctx).loeschen(id, [ORIGINAL]);
          throw e;
        }
        try {
          await ctx.jobs.senden("varianten", { id });
        } catch (e) {
          ctx.log("warn", "medien: Job nicht eingereiht, holt der Cron nach", { id, fehler: (e as Error).message });
        }
        return new Antwort(202, { id, status: "wartet" });
      },
    },
    {
      methode: "GET", pfad: "/api/medien/:id", recht: "medien.hochladen",
      handler: async ({ params, nutzer }) => status(await eigenes(ctx, params.id, nutzer!.id)),
    },
    {
      methode: "DELETE", pfad: "/api/medien/:id", recht: "medien.hochladen",
      handler: async ({ params, nutzer }) => { await loescheMedien([await eigenes(ctx, params.id, nutzer!.id)], ctx); },
    },
    {
      // Öffentlich: Medien sind zum Anzeigen da (katalog, inhalte, profil). Ausgeliefert wird nur, was als Variante
      // eingetragen ist, also nie das ungeprüfte Original.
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
