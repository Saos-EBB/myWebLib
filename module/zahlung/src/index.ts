import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, KernelStartFehler, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `zahlung` (Handoff docs/kernel/module/zahlung.md), Schritt 1: Manifest, Zahlung starten, Anbieter `fake`.
 * Stripe, Webhook, Abos und Erstattung kommen in Schritt 2 und 3. Ports sind nicht entschieden: `starteZahlung`
 * ist darum nur eine Funktion des Moduls, die ein späterer Port `zahlung.starten` aufruft.
 */

export const ZahlungConfig = z.object({
  /** Schritt 1 kennt nur `fake`; `stripe` kommt mit Schritt 2. */
  anbieter: z.enum(["fake"]),
  waehrung: z.string().regex(/^[A-Z]{3}$/, "ISO 4217, z. B. EUR").default("EUR"),
}).strict();
export type ZahlungConfig = z.output<typeof ZahlungConfig>;
type Ctx = ModulKontext<ZahlungConfig>;

const Eingegangen = z.object({ zahlungId: z.uuid(), referenz: z.string(), betragCent: z.number().int().positive(), waehrung: z.string() }).strict();
const Fehlgeschlagen = z.object({ zahlungId: z.uuid(), referenz: z.string() }).strict();

export interface Start {
  readonly betragCent: number;
  readonly referenz: string;
}
export interface Gestartet {
  readonly id: string;
  /** Wohin der Käufer geht. Beim Anbieter fake: die Testkasse dieses Moduls. */
  readonly url: string;
}

const StartSchema = z.object({ betragCent: z.number().int().positive().max(100_000_000), referenz: z.string().min(1).max(200) }).strict();

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("zahlung braucht eine Datenbank");
  return ctx.db;
}

/**
 * Startet eine Zahlung. Gleiche Referenz, solange die Zahlung offen ist: dieselbe Zahlung (sicher bei Wiederholung).
 * Ist sie schon bezahlt: Fehler. Nach einem Fehlschlag: neue Zahlung.
 */
export async function starteZahlung(ctx: Ctx, start: Start): Promise<Gestartet> {
  const s = StartSchema.parse(start);
  const zeile = await db(ctx).tx(null, async (c) => {
    const neu = await c.query(
      `INSERT INTO zahlungen (referenz, betrag_cent, waehrung, anbieter) VALUES ($1, $2, $3, $4)
       ON CONFLICT (referenz) WHERE status IN ('offen', 'bezahlt') DO NOTHING RETURNING id, status, betrag_cent`,
      [s.referenz, s.betragCent, ctx.config.waehrung, ctx.config.anbieter],
    );
    if (neu.rowCount) return neu.rows[0];
    return (await c.query("SELECT id, status, betrag_cent FROM zahlungen WHERE referenz = $1 AND status IN ('offen', 'bezahlt')", [s.referenz])).rows[0];
  });
  if (zeile.status === "bezahlt") throw new Error(`Referenz ${s.referenz} ist schon bezahlt`);
  if (zeile.betrag_cent !== s.betragCent) throw new Error(`Referenz ${s.referenz} ist schon mit anderem Betrag offen`);
  return { id: zeile.id, url: `/zahlung/fake/${zeile.id}` };
}

/** Testkasse: setzt eine offene Zahlung auf bezahlt oder fehlgeschlagen und sendet das Event. Zweiter Aufruf ändert nichts. */
async function fakeAbschliessen(ctx: Ctx, id: string, ergebnis: "bezahlt" | "fehlgeschlagen") {
  return db(ctx).tx(null, async (c) => {
    const r = await c.query(
      `UPDATE zahlungen SET status = $2, geaendert = now() WHERE id = $1 AND anbieter = 'fake' AND status = 'offen'
       RETURNING id, referenz, betrag_cent, waehrung`,
      [id, ergebnis],
    );
    if (r.rowCount) {
      const z0 = r.rows[0];
      if (ergebnis === "bezahlt") await ctx.events.senden(c, "zahlung.eingegangen", { zahlungId: z0.id, referenz: z0.referenz, betragCent: z0.betrag_cent, waehrung: z0.waehrung });
      else await ctx.events.senden(c, "zahlung.fehlgeschlagen", { zahlungId: z0.id, referenz: z0.referenz });
      return { status: ergebnis };
    }
    const alt = await c.query("SELECT status FROM zahlungen WHERE id = $1 AND anbieter = 'fake'", [id]);
    if (!alt.rowCount) throw new HttpFehler("nicht_gefunden");
    return { status: alt.rows[0].status as string };
  });
}

/** Nur hier darf die Testkasse laufen. */
const FAKE_ERLAUBT: ReadonlySet<string> = new Set(["development", "test"]);

const Id = z.object({ id: z.uuid() });

export default defineModul({
  name: "zahlung",
  version: "0.1.0",
  zweck: "Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.",
  braucht: [],
  config: ZahlungConfig,
  rechte: ["zahlung.erstatten"],
  routen: (ctx) => {
    // Positivliste: ohne NODE_ENV (vergessen in Produktion) könnte sonst jeder über die Testkasse Zahlungen auf bezahlt setzen.
    if (ctx.config.anbieter === "fake" && !FAKE_ERLAUBT.has(process.env.NODE_ENV ?? "")) {
      throw new KernelStartFehler([`Modul 'zahlung': Anbieter fake nur mit NODE_ENV=development oder test (ist: ${process.env.NODE_ENV ?? "nicht gesetzt"})`]);
    }
    const pfadId = (p: Readonly<Record<string, string>>) => {
      const r = Id.safeParse(p);
      if (!r.success) throw new HttpFehler("nicht_gefunden");
      return r.data.id;
    };
    return [
      { methode: "POST", pfad: "/api/zahlung/fake/:id/bezahlen", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: (a) => fakeAbschliessen(ctx, pfadId(a.params), "bezahlt") },
      { methode: "POST", pfad: "/api/zahlung/fake/:id/ablehnen", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: (a) => fakeAbschliessen(ctx, pfadId(a.params), "fehlgeschlagen") },
    ];
  },
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  events: {
    sendet: { "zahlung.eingegangen": Eingegangen, "zahlung.fehlgeschlagen": Fehlgeschlagen },
  },
  // Schritt 1 speichert keine Person: nur Referenz und Betrag, die Person kennt der Aufrufer.
  // Mit Stripe (E-Mail, Kunden-ID) und Abos (user_id) kommen daten, export und loeschen (nach k06).
  daten: "keine",
  smoke: async (ctx) => {
    if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM zahlungen LIMIT 1"));
  },
});
