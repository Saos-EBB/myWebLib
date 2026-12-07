import { z } from "zod";
import type { ModuleDb } from "../db/module-db";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import { defineModul, type ModulKontext } from "../manifest";
import { join } from "node:path";
import type { ModulManifest } from "../manifest";
import { zip } from "./zip";
import { RECHTSTEXTE_RECHT, rechtstexteRouten } from "./rechtstexte";
import { erstelleVerzeichnis } from "./verzeichnis";

/**
 * DSGVO-Grundgerüst (Handoff k06), Kernel-Modul `dsgvo`: Einwilligungen; später Export (Art. 15), Löschung (Art. 17)
 * und Verarbeitungsverzeichnis (Art. 30) aus den `daten`-Blöcken aller Module.
 */
export const DSGVO = "dsgvo";
type Ctx = ModulKontext<unknown>;

function db(ctx: Ctx): ModuleDb {
  if (!ctx.db) throw new HttpFehler("intern", "Kernel ohne DB gestartet");
  return ctx.db;
}
function angemeldet(n: Nutzer | null): Nutzer {
  if (!n) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return n;
}

export const Einwilligung = z.object({
  zweck: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  version: z.string().trim().min(1).max(40),
  erteilt: z.boolean(),
}).strict();

/** Was der Export über die geladenen Module wissen muss (kommt aus ladeKernel). */
export interface DsgvoModulInfo {
  readonly manifest: ModulManifest<any>;
  readonly kontext: ModulKontext<any>;
}
export interface DsgvoOptionen {
  /** Alle geladenen Module in Startreihenfolge (steht erst nach dem Laden fest). */
  readonly module: () => readonly DsgvoModulInfo[];
  /** Prüft das Passwort beim Konto: true/false, null = Konto hat keins (nur Passkey). */
  readonly passwortOk: (nutzerId: string, passwort: string) => Promise<boolean | null>;
}

/**
 * Ruft loeschen(personId) jedes Moduls mit Personendaten in UMGEKEHRTER Startreihenfolge: wer andere braucht,
 * löscht zuerst; `konto` (startet zuerst) zuletzt und sendet dann `konto.geloescht`. Module mit
 * `aufbewahrung: "gesetzlich"` pseudonymisieren oder sperren dort selbst, statt zu löschen.
 */
export async function loescheUeberall(module: readonly DsgvoModulInfo[], nutzerId: string, fertig: (modul: string) => Promise<void>): Promise<void> {
  for (const { manifest: m, kontext } of [...module].reverse()) {
    if (m.daten === "keine" || !m.loeschen) continue;
    try {
      await m.loeschen(nutzerId, kontext);
    } catch (e) {
      throw new Error(`${m.name}: ${(e as Error).message}`);
    }
    await fertig(m.name);
  }
}

export const EXPORT_TAGE = 7;

/** Ruft export(personId) jedes Moduls mit Personendaten und packt je Modul eine JSON-Datei ins ZIP. */
export async function sammleExport(module: readonly DsgvoModulInfo[], nutzerId: string, jetzt = new Date()): Promise<Buffer> {
  const dateien = [];
  const inhalt: string[] = [];
  for (const { manifest: m, kontext } of module) {
    if (m.daten === "keine" || !m.export) continue;
    const daten = await m.export(nutzerId, kontext);
    dateien.push({ name: `${m.name}.json`, inhalt: Buffer.from(JSON.stringify(daten, null, 2) + "\n") });
    inhalt.push(`- ${m.name}.json: ${m.zweck} Tabellen: ${m.daten.map((d) => d.tabelle).join(", ")}`);
  }
  const liesmich = [
    "Auskunft nach Art. 15 DSGVO",
    `Erstellt: ${jetzt.toISOString()}`,
    `Person: ${nutzerId}`,
    "",
    "Je Modul eine Datei mit allen dort gespeicherten Daten zu dieser Person:",
    ...inhalt,
    "",
  ].join("\n");
  return zip([{ name: "LIESMICH.txt", inhalt: Buffer.from(liesmich) }, ...dateien], jetzt);
}

export function dsgvoModul(opt: DsgvoOptionen) {
  return defineModul({
    name: DSGVO,
    version: "0.1.0",
    zweck: "Einwilligungen, Auskunft, Löschung und Verarbeitungsverzeichnis; gehört zum Kernel.",
    braucht: [],
    rechte: [RECHTSTEXTE_RECHT],
    migrationen: join(__dirname, "../../db/dsgvo"),
    ui: {},
    jobs: {
      export: {
        versuche: 3,
        handler: async (d, ctx) => {
          const { id } = z.object({ id: z.uuid() }).parse(d);
          const auftrag = (await db(ctx).tx(null, (c) => c.query<{ nutzer_id: string; status: string }>(
            "SELECT nutzer_id, status FROM exporte WHERE id = $1", [id]))).rows[0];
          // Mindestens einmal zugestellt: was schon fertig ist, nicht nochmal.
          if (!auftrag || auftrag.status !== "wartet") return;
          try {
            const datei = await sammleExport(opt.module(), auftrag.nutzer_id);
            await db(ctx).tx(auftrag.nutzer_id, (c) => c.query(
              `UPDATE exporte SET status = 'fertig', datei = $2, fertig = now(), ablauf = now() + make_interval(days => $3)
                WHERE id = $1 AND status = 'wartet'`, [id, datei, EXPORT_TAGE]));
            ctx.log("info", "DSGVO-Export fertig", { auftrag: id, bytes: datei.length });
          } catch (e) {
            ctx.log("error", "DSGVO-Export fehlgeschlagen", { auftrag: id, fehler: (e as Error).message });
            await db(ctx).tx(auftrag.nutzer_id, (c) => c.query(
              "UPDATE exporte SET status = 'fehler', fehler = $2 WHERE id = $1 AND status = 'wartet'", [id, (e as Error).message.slice(0, 500)]));
          }
        },
      },
      loeschen: {
        versuche: 5,
        handler: async (d, ctx) => {
          const { id } = z.object({ id: z.uuid() }).parse(d);
          const auftrag = (await db(ctx).tx(null, (c) => c.query<{ nutzer_id: string; status: string }>(
            "SELECT nutzer_id, status FROM loeschauftraege WHERE id = $1", [id]))).rows[0];
          if (!auftrag || auftrag.status !== "wartet") return;
          try {
            await loescheUeberall(opt.module(), auftrag.nutzer_id, (modul) => db(ctx).tx(null, (c) => c.query(
              "UPDATE loeschauftraege SET module = array_append(array_remove(module, $2), $2) WHERE id = $1", [id, modul])).then(() => {}));
          } catch (e) {
            // Fehler merken und werfen: pg-boss versucht es erneut, jedes loeschen() ist idempotent.
            await db(ctx).tx(null, (c) => c.query("UPDATE loeschauftraege SET fehler = $2 WHERE id = $1", [id, (e as Error).message.slice(0, 500)]));
            ctx.log("error", "DSGVO-Löschung fehlgeschlagen", { auftrag: id, fehler: (e as Error).message });
            throw e;
          }
          await db(ctx).tx(null, (c) => c.query("UPDATE loeschauftraege SET status = 'fertig', fertig = now(), fehler = NULL WHERE id = $1", [id]));
          ctx.log("info", "DSGVO-Löschung fertig", { auftrag: id });
        },
      },
      "exporte-aufraeumen": {
        cron: "37 3 * * *",
        handler: async (_d, ctx) => {
          await db(ctx).tx(null, async (c) => {
            await c.query("DELETE FROM exporte WHERE ablauf <= now() OR erstellt < now() - interval '30 days'");
            await c.query("DELETE FROM loeschauftraege WHERE status = 'fertig' AND fertig < now() - interval '3 years'");
          });
        },
      },
    },
    daten: [
      { tabelle: "exporte", personenbezug: ["nutzer_id", "Export aller Personendaten (ZIP)"], zweck: "Auskunft nach Art. 15", aufbewahrung: { tage: 30 } },
      { tabelle: "loeschauftraege", personenbezug: ["nutzer_id"], zweck: "Nachweis der Löschung (Art. 5 Abs. 2)", aufbewahrung: { tage: 1095 } },
      { tabelle: "einwilligungen", personenbezug: ["nutzer_id", "Zweck", "Version", "Zeitpunkt"], zweck: "Nachweis von Einwilligungen (Art. 7 Abs. 1)", aufbewahrung: "bis-loeschung" },
    ],
    export: async (id, ctx) => ({
      einwilligungen: (await db(ctx).tx(id, (c) => c.query(
        "SELECT zweck, version, erteilt, zeit FROM einwilligungen WHERE nutzer_id = $1 ORDER BY id", [id]))).rows,
    }),
    loeschen: async (id, ctx) => {
      await db(ctx).tx(id, async (c) => {
        await c.query("DELETE FROM einwilligungen WHERE nutzer_id = $1", [id]);
        await c.query("DELETE FROM exporte WHERE nutzer_id = $1", [id]);
      });
    },
    smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM einwilligungen LIMIT 1")); },
    routen: (ctx) => [
      ...rechtstexteRouten(ctx, () => erstelleVerzeichnis(opt.module()).eintraege),
      {
        // Aktueller Stand je Zweck = die neueste Zeile.
        methode: "GET", pfad: "/api/dsgvo/einwilligungen", oeffentlich: true,
        handler: async ({ nutzer }) => {
          const { id } = angemeldet(nutzer);
          return (await db(ctx).tx(id, (c) => c.query(
            `SELECT DISTINCT ON (zweck) zweck, version, erteilt, zeit FROM einwilligungen
              WHERE nutzer_id = $1 ORDER BY zweck, id DESC`, [id]))).rows;
        },
      },
      {
        methode: "POST", pfad: "/api/dsgvo/einwilligungen", oeffentlich: true, body: Einwilligung,
        handler: async ({ nutzer, body }) => {
          const { id } = angemeldet(nutzer);
          const r = await db(ctx).tx(id, (c) => c.query<{ zeit: Date }>(
            "INSERT INTO einwilligungen (nutzer_id, zweck, version, erteilt) VALUES ($1, $2, $3, $4) RETURNING zeit",
            [id, body.zweck, body.version, body.erteilt]));
          return new Antwort(201, { ...body, zeit: r.rows[0]!.zeit });
        },
      },
      {
        // Startet den Export als Job; ein wartender Auftrag je Nutzer.
        methode: "POST", pfad: "/api/dsgvo/export", oeffentlich: true, rate: { max: 5, fensterSek: 3600 },
        handler: async ({ nutzer }) => {
          const { id: nutzerId } = angemeldet(nutzer);
          const r = await db(ctx).tx(nutzerId, (c) => c.query<{ id: string }>(
            "INSERT INTO exporte (nutzer_id) VALUES ($1) ON CONFLICT (nutzer_id) WHERE status = 'wartet' DO NOTHING RETURNING id", [nutzerId]));
          const id = r.rows[0]?.id;
          if (!id) throw new HttpFehler("ungueltig", "Ein Export läuft schon");
          await ctx.jobs.senden("export", { id });
          return new Antwort(202, { id, status: "wartet" });
        },
      },
      {
        // Konto mit allen Daten löschen. Mit Passwort, falls das Konto eins hat; sonst reicht die Bestätigung.
        methode: "POST", pfad: "/api/dsgvo/loeschen", oeffentlich: true, rate: { max: 5, fensterSek: 900 },
        body: z.object({ bestaetigen: z.literal(true), passwort: z.string().max(1024).optional() }).strict(),
        handler: async ({ nutzer, body }) => {
          const { id: nutzerId } = angemeldet(nutzer);
          const ok = await opt.passwortOk(nutzerId, body.passwort ?? "");
          if (ok === false) throw new HttpFehler("verboten", "Passwort stimmt nicht");
          const r = await db(ctx).tx(nutzerId, (c) => c.query<{ id: string }>(
            "INSERT INTO loeschauftraege (nutzer_id) VALUES ($1) ON CONFLICT (nutzer_id) WHERE status = 'wartet' DO NOTHING RETURNING id", [nutzerId]));
          const id = r.rows[0]?.id;
          if (!id) throw new HttpFehler("ungueltig", "Die Löschung läuft schon");
          await ctx.jobs.senden("loeschen", { id });
          return new Antwort(202, { id, status: "wartet" });
        },
      },
      {
        methode: "GET", pfad: "/api/dsgvo/export", oeffentlich: true,
        handler: async ({ nutzer }) => {
          const { id } = angemeldet(nutzer);
          return (await db(ctx).tx(id, (c) => c.query(
            "SELECT id, status, erstellt, fertig, ablauf FROM exporte WHERE nutzer_id = $1 ORDER BY erstellt DESC", [id]))).rows;
        },
      },
      {
        methode: "GET", pfad: "/api/dsgvo/export/:id", oeffentlich: true,
        handler: async ({ nutzer, params }) => {
          const { id: nutzerId } = angemeldet(nutzer);
          const id = z.uuid().safeParse(params.id);
          if (!id.success) throw new HttpFehler("nicht_gefunden", "Export gibt es nicht");
          const datei = (await db(ctx).tx(nutzerId, (c) => c.query<{ datei: Buffer }>(
            "SELECT datei FROM exporte WHERE id = $1 AND nutzer_id = $2 AND status = 'fertig' AND ablauf > now()", [id.data, nutzerId]))).rows[0]?.datei;
          if (!datei) throw new HttpFehler("nicht_gefunden", "Export gibt es nicht oder er ist abgelaufen");
          return new Antwort(200, datei, {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="auskunft-${id.data.slice(0, 8)}.zip"`,
          });
        },
      },
    ],
  });
}
