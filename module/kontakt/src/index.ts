import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";

/**
 * Modul `kontakt`: Kontaktformular, Anfragen, Angebote (Handoff docs/kernel/module/kontakt.md).
 * Schritt 1: Manifest, Tabelle `anfragen`, öffentliches Formular mit Altcha + Rate-Limit, Mail an den Empfänger.
 * Admin-Liste und Angebote: Schritt 2. Fristen-Job: Schritt 3.
 * Herkunft: S2 contact.module.ts (Idee), Reusable oeffentliches-formular-absichern.
 */

export const KontaktConfig = z.object({
  /** Wer die Anfragen per Mail bekommt. */
  empfaenger: z.email(),
  /** Frist für den Löschjob (Schritt 3). Rechtlich noch offen, Vorschlag 12 Monate. */
  aufbewahrungTage: z.number().int().min(1).max(3650).default(365),
  /** Telefon als Pflichtfeld. */
  telefonPflicht: z.boolean().default(false),
}).strict();
export type KontaktConfig = z.output<typeof KontaktConfig>;

/** Eine Zeile ohne Steuerzeichen (landet im Mail-Betreff). */
const zeile = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*$/u, "keine Zeilenumbrüche oder Steuerzeichen");

export const AnfrageBody = z.object({
  name: zeile(200),
  email: z.email().max(320),
  telefon: z.string().trim().max(50).regex(/^[0-9+()/ .-]*$/, "nur Ziffern, Leerzeichen und + ( ) / . -").optional(),
  nachricht: z.string().trim().min(1).max(5000),
}).strict();

const NeueAnfrage = z.object({ id: z.uuid(), name: z.string(), email: z.string(), telefon: z.string().nullable(), nachricht: z.string() }).strict();

function db(ctx: ModulKontext<KontaktConfig>) {
  if (!ctx.db) throw new HttpFehler("intern", "kontakt läuft ohne DB");
  return ctx.db;
}

function routen(ctx: ModulKontext<KontaktConfig>): Route<any, any>[] {
  return [
    {
      methode: "POST", pfad: "/api/kontakt", oeffentlich: true, altcha: true, rate: { max: 5, fensterSek: 600 }, body: AnfrageBody,
      handler: async ({ body, nutzer }) => {
        const b = body as z.output<typeof AnfrageBody>;
        const telefon = b.telefon ? b.telefon : null;
        if (ctx.config.telefonPflicht && !telefon) throw new HttpFehler("ungueltig", "Telefon fehlt", [{ pfad: "telefon", nachricht: "Pflichtfeld" }]);
        await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<{ id: string }>(
            "INSERT INTO anfragen (name, email, telefon, nachricht, nutzer_id) VALUES ($1, $2, $3, $4, $5) RETURNING id",
            [b.name, b.email, telefon, b.nachricht, nutzer?.id ?? null],
          );
          const id = r.rows[0]!.id;
          // Event ohne Personendaten: wer mehr braucht, liest über kontakt.
          await ctx.events.senden(c, "kontakt.anfrage_eingegangen", { id });
          await ctx.mail.senden(c, "neue-anfrage", ctx.config.empfaenger, { id, name: b.name, email: b.email, telefon, nachricht: b.nachricht }, { schluessel: `anfrage-${id}` });
        });
        // Gleiche Antwort für alle: keine ID nach außen.
        return new Antwort(202, { ok: true });
      },
    },
  ];
}

export default defineModul({
  name: "kontakt",
  version: "0.1.0",
  zweck: "Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).",
  braucht: [],
  config: KontaktConfig,
  rechte: [],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  events: { sendet: { "kontakt.anfrage_eingegangen": z.object({ id: z.uuid() }).strict() } },
  mails: {
    "neue-anfrage": {
      daten: NeueAnfrage,
      // Layout aus k10/2: Bausteine escapen selbst, Farben/Marke aus dem Mandanten.
      erstelle: (d: z.output<typeof NeueAnfrage>, ctx) => {
        const b = ctx.mail.bausteine;
        const fakten: [string, string][] = [["Name", d.name], ["E-Mail", d.email], ...(d.telefon ? [["Telefon", d.telefon] as [string, string]] : [])];
        return {
          betreff: `Neue Anfrage von ${d.name}`,
          ...ctx.mail.layout({
            titel: "Neue Anfrage",
            vorschau: `${d.name}: ${d.nachricht.slice(0, 80)}`,
            grund: "Du bekommst diese Mail, weil deine Adresse als Empfänger des Kontaktformulars eingetragen ist.",
            inhalt: [b.fakten(fakten), ...d.nachricht.split(/\n{2,}/).map((a) => b.absatz(a)), b.klein(`Anfrage ${d.id}`)],
          }),
        };
      },
    },
  },
  daten: [
    // Manifest ist statisch: die Frist hier ist der Standard, die wirksame steht in config.aufbewahrungTage.
    { tabelle: "anfragen", personenbezug: ["name", "email", "telefon", "nachricht"], zweck: "Anfrage beantworten", aufbewahrung: { tage: 365 } },
  ],
  // Zuordnung über das Konto (nutzer_id), nicht über die Mail-Adresse: eine Adresse beweist nicht, wem sie gehört.
  export: async (personId, ctx) => {
    if (!ctx.db) return { anfragen: [] };
    const r = await ctx.db.tx(null, (c) => c.query(
      "SELECT id, name, email, telefon, nachricht, status, erstellt FROM anfragen WHERE nutzer_id = $1 ORDER BY erstellt", [personId]));
    return { anfragen: r.rows };
  },
  loeschen: async (personId, ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("DELETE FROM anfragen WHERE nutzer_id = $1", [personId]));
  },
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM anfragen LIMIT 1"));
  },
});
