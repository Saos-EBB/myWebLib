import { z } from "zod";
import type { ModuleDb } from "../db/module-db";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import { defineModul, type ModulKontext } from "../manifest";
import { join } from "node:path";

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

export function dsgvoModul() {
  return defineModul({
    name: DSGVO,
    version: "0.1.0",
    zweck: "Einwilligungen, Auskunft, Löschung und Verarbeitungsverzeichnis; gehört zum Kernel.",
    braucht: [],
    rechte: [],
    migrationen: join(__dirname, "../../db/dsgvo"),
    ui: {},
    daten: [
      { tabelle: "einwilligungen", personenbezug: ["nutzer_id", "Zweck", "Version", "Zeitpunkt"], zweck: "Nachweis von Einwilligungen (Art. 7 Abs. 1)", aufbewahrung: "bis-loeschung" },
    ],
    export: async (id, ctx) => ({
      einwilligungen: (await db(ctx).tx(id, (c) => c.query(
        "SELECT zweck, version, erteilt, zeit FROM einwilligungen WHERE nutzer_id = $1 ORDER BY id", [id]))).rows,
    }),
    loeschen: async (id, ctx) => { await db(ctx).tx(id, (c) => c.query("DELETE FROM einwilligungen WHERE nutzer_id = $1", [id])); },
    smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM einwilligungen LIMIT 1")); },
    routen: (ctx) => [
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
    ],
  });
}
