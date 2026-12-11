import type { IncomingMessage } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import busboy from "busboy";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { Abgelehnt, anzeigeName, headerName, pruefeDatei } from "./pruefung";
import { DateiSpeicher } from "./speicher";

/**
 * Modul `upload`: Formular-Uploads (Bewerbung, Anhänge) mit Limits, Endungs-Allowlist, Magic Bytes, Neukodieren von
 * Bildern und Download nur für Berechtigte (docs/kernel/module/upload.md). Eigenes Modul neben `medien`: dort geht es
 * um öffentliche Bildvarianten, hier um private Dateien. Der Kernel liest den Body (Route `roh`, begrenzt), busboy
 * zerlegt ihn; gespeichert wird erst, wenn alle Dateien der Anfrage geprüft sind.
 */

/** Nur Endungen, die das Modul prüfen kann (Magic Bytes); jpg/png werden zusätzlich neu kodiert. */
const ENDUNG = z.enum(["pdf", "jpg", "jpeg", "png"]);
const FELD_BYTES = 16 * 1024;

export const UploadConfig = z.object({
  /** Ordner der Dateien, außerhalb des Webroots; relativ zum Arbeitsordner des Prozesses. */
  verzeichnis: z.string().min(1).default("daten/upload"),
  maxDateiBytes: z.number().int().positive().max(100 * 1024 * 1024).default(10 * 1024 * 1024),
  maxDateien: z.number().int().positive().max(100).default(5),
  maxFelder: z.number().int().min(0).max(1000).default(20),
  /** `limitInputPixels` für sharp (Pixel-Flood). */
  maxPixel: z.number().int().positive().default(50_000_000),
  /** Formularname → erlaubte Endungen (klein, ohne Punkt). Unbekannte Formulare gibt es nicht (404). */
  formulare: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), z.object({ endungen: z.array(ENDUNG).min(1) }).strict()).default({}),
}).strict();
export type UploadConfig = z.output<typeof UploadConfig>;
type Ctx = ModulKontext<UploadConfig>;

const ID = z.uuid();

interface Zeile {
  readonly id: string;
  readonly formular: string;
  readonly originalname: string;
  readonly typ: string;
  readonly groesse: number;
  readonly sha256: string;
  readonly besitzer: string;
  readonly erstellt: Date;
}

const speicherJeCtx = new WeakMap<object, DateiSpeicher>();
function speicher(ctx: Ctx): DateiSpeicher {
  let s = speicherJeCtx.get(ctx);
  if (!s) {
    s = new DateiSpeicher(ctx.config.verzeichnis);
    speicherJeCtx.set(ctx, s);
  }
  return s;
}

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("upload braucht eine Datenbank");
  return ctx.db;
}

interface Roh { readonly name: string; readonly bytes: Buffer }
interface Zerlegt { readonly dateien: Roh[]; readonly zuGross: boolean; readonly kaputt: boolean }

/** Zerlegt den multipart-Body. Limits aus der Config; wer eins reißt, setzt `zuGross`. Nichts davon landet auf der Platte. */
function zerlege(req: IncomingMessage, body: Buffer, cfg: UploadConfig): Promise<Zerlegt> {
  return new Promise((ok) => {
    const dateien: Roh[] = [];
    let zuGross = false;
    let kaputt = false;
    let fertig = false;
    const ende = () => { if (!fertig) { fertig = true; ok({ dateien, zuGross, kaputt }); } };
    let bb: busboy.Busboy;
    try {
      bb = busboy({
        headers: req.headers,
        limits: { fileSize: cfg.maxDateiBytes, files: cfg.maxDateien, fields: cfg.maxFelder, fieldSize: FELD_BYTES, parts: cfg.maxDateien + cfg.maxFelder },
        defParamCharset: "utf8",
      });
    } catch {
      return ok({ dateien, zuGross, kaputt: true });
    }
    bb.on("file", (_feld, strom, info) => {
      const teile: Buffer[] = [];
      strom.on("data", (t: Buffer) => teile.push(t));
      strom.on("limit", () => { zuGross = true; });
      strom.on("end", () => { dateien.push({ name: info.filename ?? "", bytes: Buffer.concat(teile) }); });
    });
    bb.on("field", (_n, _w, info) => { if (info.valueTruncated || info.nameTruncated) zuGross = true; });
    bb.on("filesLimit", () => { zuGross = true; });
    bb.on("fieldsLimit", () => { zuGross = true; });
    bb.on("partsLimit", () => { zuGross = true; });
    bb.on("error", () => { kaputt = true; ende(); });
    bb.on("close", ende);
    bb.end(body);
  });
}

async function loescheVon(personId: string, ctx: Ctx): Promise<void> {
  const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string }>("SELECT id FROM dateien WHERE besitzer = $1", [personId]));
  // Dateien zuerst, dann die Zeilen: bricht es dazwischen ab, holt die Wiederholung den Rest (idempotent).
  await speicher(ctx).loeschen(rows.map((r) => r.id));
  await db(ctx).tx(null, (c) => c.query("DELETE FROM dateien WHERE besitzer = $1", [personId]));
}

async function abgelehnt(ctx: Ctx, nutzerId: string, formular: string, grund: string): Promise<void> {
  // Weder Dateiinhalt noch Originalname ins Audit.
  await db(ctx).tx(nutzerId, (c) => ctx.audit.log(c, { aktion: "upload_abgelehnt", ziel: formular, details: { grund } }));
}

export default defineModul({
  name: "upload",
  version: "0.1.0",
  zweck: "Formular-Uploads mit Limits, Magic-Byte-Prüfung, Neukodieren von Bildern und geschütztem Download.",
  status: "in-arbeit",
  bedarf: { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null },
  braucht: [],
  config: UploadConfig,
  rechte: ["upload.hochladen", "upload.lesen"],
  migrationen: join(__dirname, "../sql"),
  ui: {},
  events: {
    sendet: {
      // Datei ist gespeichert und eingetragen. Hörer (Virenscan A2v, Dokumenten-Auswertung A5) hängen sich hier an.
      "upload.hochgeladen": z.object({ id: z.uuid(), formular: z.string(), typ: z.string(), groesse: z.number().int(), sha256: z.string(), besitzer: z.uuid() }),
    },
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(daten);
        await loescheVon(id, ctx);
      },
    },
  },
  ports: {
    // Für andere Module (Virenscan, Dokumenten-Auswertung). Prüft keine Nutzerrechte: der aufrufende Code ist dafür verantwortlich.
    lesen: {
      ein: z.object({ id: z.uuid() }),
      aus: z.object({
        id: z.uuid(), formular: z.string(), originalname: z.string(), typ: z.string(), groesse: z.number().int(),
        sha256: z.string(), besitzer: z.uuid(), bytes: z.instanceof(Buffer),
      }).nullable(),
      fn: async ({ id }: { id: string }, ctx) => {
        const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM dateien WHERE id = $1", [id]));
        const z = rows[0];
        if (!z) return null;
        const bytes = await speicher(ctx).lesen(id);
        if (!bytes) return null;
        return { id: z.id, formular: z.formular, originalname: z.originalname, typ: z.typ, groesse: z.groesse, sha256: z.sha256, besitzer: z.besitzer, bytes };
      },
    },
  },
  daten: [
    { tabelle: "dateien", personenbezug: ["besitzer", "originalname", "Dateiinhalt"], zweck: "Entgegennahme von Unterlagen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => {
    const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM dateien WHERE besitzer = $1 ORDER BY erstellt", [personId]));
    return rows.map((r) => ({ id: r.id, formular: r.formular, name: r.originalname, typ: r.typ, groesse: r.groesse, sha256: r.sha256, erstellt: r.erstellt }));
  },
  loeschen: loescheVon,
  smoke: async (ctx) => {
    await speicher(ctx).pruefe();
    await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM dateien LIMIT 1"));
  },
  routen: (ctx) => {
    const cfg = ctx.config;
    // Obergrenze für den ganzen Body: alle erlaubten Dateien und Felder plus Rahmen. Die genauen Limits prüft busboy.
    const gesamt = cfg.maxDateien * cfg.maxDateiBytes + cfg.maxFelder * FELD_BYTES + 64 * 1024;
    return [
      {
        methode: "POST", pfad: "/api/upload/:formular", recht: "upload.hochladen",
        roh: { maxBytes: gesamt, typen: ["multipart/form-data"] },
        handler: async ({ params, body, req, nutzer }) => {
          const formular = params.formular ?? "";
          const f = Object.hasOwn(cfg.formulare, formular) ? cfg.formulare[formular] : undefined;
          if (!f) throw new HttpFehler("nicht_gefunden", "Formular nicht gefunden");
          const z1 = await zerlege(req, body as Buffer, cfg);
          if (z1.kaputt) throw new HttpFehler("ungueltig", "Upload ist kein gültiges multipart");
          if (z1.zuGross) {
            await abgelehnt(ctx, nutzer!.id, formular, "zu_gross");
            throw new HttpFehler("zu_gross", "Datei, Anzahl oder Felder über dem Limit");
          }
          if (z1.dateien.length === 0) throw new HttpFehler("ungueltig", "Keine Datei im Upload");
          // Alles prüfen, bevor etwas gespeichert wird: eine abgelehnte Datei lehnt den ganzen Upload ab.
          const fertig: { id: string; name: string; typ: string; bytes: Buffer; sha256: string }[] = [];
          try {
            for (const d of z1.dateien) {
              const p = await pruefeDatei(d.name, d.bytes, f.endungen, cfg.maxPixel);
              fertig.push({ id: randomUUID(), name: anzeigeName(d.name), typ: p.typ, bytes: p.bytes, sha256: createHash("sha256").update(p.bytes).digest("hex") });
            }
          } catch (e) {
            if (!(e instanceof Abgelehnt)) throw e;
            await abgelehnt(ctx, nutzer!.id, formular, e.grund);
            throw new HttpFehler("medientyp", "Dateityp nicht erlaubt oder Inhalt passt nicht zur Endung");
          }
          try {
            for (const d of fertig) {
              await speicher(ctx).schreiben(d.id, d.bytes);
            }
            // Zeilen und Events in einer Transaktion: kein Event ohne Eintrag.
            await db(ctx).tx(nutzer!.id, async (c) => {
              for (const d of fertig) {
                await c.query(
                  "INSERT INTO dateien (id, formular, originalname, typ, groesse, sha256, besitzer) VALUES ($1, $2, $3, $4, $5, $6, $7)",
                  [d.id, formular, d.name, d.typ, d.bytes.length, d.sha256, nutzer!.id]);
                await ctx.events.senden(c, "upload.hochgeladen", { id: d.id, formular, typ: d.typ, groesse: d.bytes.length, sha256: d.sha256, besitzer: nutzer!.id });
              }
            });
          } catch (e) {
            // Auch eine halb geschriebene Datei muss weg: alle IDs der Anfrage löschen (idempotent).
            await speicher(ctx).loeschen(fertig.map((d) => d.id));
            throw e;
          }
          return new Antwort(201, { dateien: fertig.map((d) => ({ id: d.id, name: d.name, typ: d.typ, groesse: d.bytes.length })) });
        },
      },
      {
        // Angemeldet (selbst geprüft, weil die Route zwei Rechte zulässt): Besitzer oder Recht upload.lesen,
        // für alle anderen gibt es die Datei nicht (404).
        methode: "GET", pfad: "/api/upload/dateien/:id", oeffentlich: true,
        handler: async ({ params, nutzer }) => {
          if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
          const id = ID.safeParse(params.id);
          if (!id.success) throw new HttpFehler("nicht_gefunden", "Datei nicht gefunden");
          const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM dateien WHERE id = $1", [id.data]));
          const z = rows[0];
          if (!z || (z.besitzer !== nutzer!.id && !nutzer!.rechte.has("upload.lesen"))) throw new HttpFehler("nicht_gefunden", "Datei nicht gefunden");
          const bytes = await speicher(ctx).lesen(z.id);
          if (!bytes) throw new HttpFehler("nicht_gefunden", "Datei nicht gefunden");
          return new Antwort(200, bytes, {
            "Content-Type": z.typ,
            "Content-Disposition": `attachment; filename="${headerName(z.originalname)}"`,
            "X-Content-Type-Options": "nosniff",
          });
        },
      },
    ];
  },
});
