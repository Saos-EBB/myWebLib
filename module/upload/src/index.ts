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

/** Query der Dateiliste (Namen und Grenzen wie `AuditFilter` im Kernel); `vor` ist die `id` der letzten Zeile der Vorseite. */
const ListeFilter = z.object({
  formular: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
  vor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

interface Zeile {
  readonly id: string;
  readonly formular: string;
  readonly originalname: string;
  readonly typ: string;
  readonly groesse: number;
  readonly sha256: string;
  readonly besitzer: string;
  readonly erstellt: Date;
  /** NULL = kein Scan gebucht. */
  readonly scan: "ungeprueft" | "sauber" | "infiziert" | "fehler" | null;
}

/** Ausliefern nur, wenn kein Scan gebucht ist oder er `sauber` meldet (fail closed). */
const AUSLIEFERBAR = "(scan IS NULL OR scan = 'sauber')";

const Hochgeladen = z.object({ id: z.uuid(), formular: z.string(), typ: z.string(), groesse: z.number().int(), sha256: z.string(), besitzer: z.uuid() });
const ScanAnfrage = z.object({ id: z.uuid() });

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

type Pruefe = (ein: { id: string; bytes: Buffer }) => Promise<{ ergebnis: "sauber" | "infiziert" | "fehler"; signatur?: string }>;

/**
 * Prüft eine Datei mit `ctx.ports.virenscan.pruefe` (idempotent, darf mehrfach laufen). `sauber`: freigeben und erst jetzt
 * `upload.hochgeladen` senden. `infiziert`: Datei löschen, Zeile bleibt. `fehler` oder Port-Fehler: wirft, `scan` bleibt
 * `ungeprueft` (Wiederholung über die Queue). Ohne gebuchtes Modul tut die Funktion nichts.
 */
async function scanne(ctx: Ctx, id: string): Promise<void> {
  const pruefe = (ctx.ports.virenscan as { pruefe?: Pruefe } | undefined)?.pruefe;
  if (!pruefe) return;
  const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>("SELECT * FROM dateien WHERE id = $1", [id]));
  const zeile = rows[0];
  if (!zeile) return;
  if (zeile.scan === "infiziert") { await speicher(ctx).loeschen([id]); return; }
  if (zeile.scan !== "ungeprueft") return;
  const bytes = await speicher(ctx).lesen(id);
  if (!bytes) throw new Error("Datei zum Scannen fehlt");
  const r = await pruefe({ id, bytes });
  if (r.ergebnis === "fehler") throw new Error("Virenscan nicht möglich");
  if (r.ergebnis === "infiziert") {
    await db(ctx).tx(null, (c) => c.query("UPDATE dateien SET scan = 'infiziert' WHERE id = $1 AND scan = 'ungeprueft'", [id]));
    await speicher(ctx).loeschen([id]);
    return;
  }
  await db(ctx).tx(null, async (c) => {
    const u = await c.query("UPDATE dateien SET scan = 'sauber' WHERE id = $1 AND scan = 'ungeprueft'", [id]);
    if (u.rowCount) await ctx.events.senden(c, "upload.hochgeladen", { id, formular: zeile.formular, typ: zeile.typ, groesse: zeile.groesse, sha256: zeile.sha256, besitzer: zeile.besitzer });
  });
}

async function abgelehnt(ctx: Ctx, nutzerId: string, formular: string, grund: string): Promise<void> {
  // Weder Dateiinhalt noch Originalname ins Audit.
  await db(ctx).tx(nutzerId, (c) => ctx.audit.log(c, { aktion: "upload_abgelehnt", ziel: formular, details: { grund } }));
}

export default defineModul({
  name: "upload",
  version: "0.2.0",
  zweck: "Formular-Uploads mit Limits, Magic-Byte-Prüfung, Neukodieren von Bildern und geschütztem Download.",
  status: "live",
  bedarf: { ramMb: 17, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  nutzt: ["virenscan"],
  config: UploadConfig,
  rechte: ["upload.hochladen", "upload.lesen"],
  migrationen: join(__dirname, "../sql"),
  ui: { seiten: "./ui/seiten", admin: "./ui/admin" },
  events: {
    sendet: {
      // Datei ist gespeichert, eingetragen und auslieferbar (mit gebuchtem Virenscan: erst nach `sauber`). Hörer (A5) hängen sich hier an.
      "upload.hochgeladen": Hochgeladen,
      // Nur intern (A2v): neue Datei wartet auf den Scan. Über die Outbox, damit es in derselben Transaktion wie der INSERT entsteht.
      "upload.scan_angefordert": ScanAnfrage,
    },
    hoert: {
      "upload.scan_angefordert": async (daten, ctx) => {
        await scanne(ctx, ScanAnfrage.parse(daten).id);
      },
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
        const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>(`SELECT * FROM dateien WHERE id = $1 AND ${AUSLIEFERBAR}`, [id]));
        const z = rows[0];
        if (!z) return null;
        const bytes = await speicher(ctx).lesen(id);
        if (!bytes) return null;
        return { id: z.id, formular: z.formular, originalname: z.originalname, typ: z.typ, groesse: z.groesse, sha256: z.sha256, besitzer: z.besitzer, bytes };
      },
    },
  },
  jobs: {
    // Nachholen: Scans, die nach den Wiederholungen der Queue noch offen sind (z. B. clamd lange aus). Wirft nie, Meldung und Audit macht virenscan.
    scannen: {
      cron: "*/15 * * * *", policy: "singleton",
      handler: async (_d, c0) => {
        const ctx = c0 as Ctx;
        if (!ctx.ports.virenscan) return;
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string }>(
          "SELECT id FROM dateien WHERE scan = 'ungeprueft' AND erstellt < now() - interval '5 minutes' ORDER BY erstellt LIMIT 20"));
        for (const r of rows) await scanne(ctx, r.id).catch(() => {});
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
          const mitScan = ctx.ports.virenscan !== undefined;
          try {
            for (const d of fertig) {
              await speicher(ctx).schreiben(d.id, d.bytes);
            }
            // Zeilen und Events in einer Transaktion: kein Event ohne Eintrag.
            await db(ctx).tx(nutzer!.id, async (c) => {
              for (const d of fertig) {
                await c.query(
                  "INSERT INTO dateien (id, formular, originalname, typ, groesse, sha256, besitzer, scan) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
                  [d.id, formular, d.name, d.typ, d.bytes.length, d.sha256, nutzer!.id, mitScan ? "ungeprueft" : null]);
                // Mit gebuchtem Virenscan wird die Datei erst nach `sauber` gemeldet (scanne), sonst sofort wie in A2.
                if (mitScan) await ctx.events.senden(c, "upload.scan_angefordert", { id: d.id });
                else await ctx.events.senden(c, "upload.hochgeladen", { id: d.id, formular, typ: d.typ, groesse: d.bytes.length, sha256: d.sha256, besitzer: nutzer!.id });
              }
            });
          } catch (e) {
            // Auch eine halb geschriebene Datei muss weg: alle IDs der Anfrage löschen (idempotent).
            await speicher(ctx).loeschen(fertig.map((d) => d.id));
            throw e;
          }
          return new Antwort(201, { dateien: fertig.map((d) => ({ id: d.id, name: d.name, typ: d.typ, groesse: d.bytes.length, scan: mitScan ? "ungeprueft" : null })) });
        },
      },
      {
        // Für die Verwaltung: Metadaten, nie Bytes. Zeigt auch ungeprüfte und infizierte Dateien (Status), geliefert werden die nur nicht.
        methode: "GET", pfad: "/api/upload/dateien", recht: "upload.lesen", query: ListeFilter,
        handler: async ({ query }) => {
          const f = query as z.output<typeof ListeFilter>;
          const bed: string[] = [];
          const w: unknown[] = [];
          if (f.formular) { w.push(f.formular); bed.push(`formular = $${w.length}`); }
          if (f.vor) { w.push(f.vor); bed.push(`(erstellt, id) < (SELECT erstellt, id FROM dateien WHERE id = $${w.length})`); }
          w.push(f.limit + 1);
          const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>(
            `SELECT id, formular, originalname, typ, groesse, besitzer, erstellt, scan FROM dateien ${bed.length ? `WHERE ${bed.join(" AND ")}` : ""} ORDER BY erstellt DESC, id DESC LIMIT $${w.length}`, w));
          const seite = rows.slice(0, f.limit);
          return {
            dateien: seite.map((r) => ({ id: r.id, formular: r.formular, name: r.originalname, typ: r.typ, groesse: r.groesse, besitzer: r.besitzer, erstellt: r.erstellt, scan: r.scan })),
            weiter: rows.length > f.limit ? seite[seite.length - 1]!.id : null,
          };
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
          const { rows } = await db(ctx).tx(null, (c) => c.query<Zeile>(`SELECT * FROM dateien WHERE id = $1 AND ${AUSLIEFERBAR}`, [id.data]));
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
