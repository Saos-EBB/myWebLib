import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import { PruefAus, PruefEin, pruefeBloecke } from "./bloecke";

/**
 * Modul `kontakt`: Kontaktformular, Anfragen, Angebote (Handoff docs/kernel/module/kontakt.md).
 * Schritt 1: Manifest, Tabelle `anfragen`, öffentliches Formular mit Altcha + Rate-Limit, Mail an den Empfänger.
 * Schritt 2: Admin-Liste, Angebot per Mail, Entscheidung eintragen (Audit k07).
 * Schritt 3: Job `fristen-loeschen` löscht Anfragen (samt Angeboten), deren letzte Änderung älter als die Frist ist.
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

const AngebotBody = z.object({
  text: z.string().trim().min(1).max(10000),
  betragCent: z.number().int().min(0).max(100_000_000).optional(),
}).strict();
const AngebotMail = z.object({ name: z.string(), text: z.string(), betragCent: z.number().int().nullable() }).strict();
const euro = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });

const NeueAnfrage = z.object({ id: z.uuid(), name: z.string(), email: z.string(), telefon: z.string().nullable(), nachricht: z.string() }).strict();

function uuid(v: string | undefined): string {
  if (!v || !z.uuid().safeParse(v).success) throw new HttpFehler("ungueltig", "ID ungültig");
  return v;
}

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
    {
      methode: "GET", pfad: "/api/kontakt/anfragen", recht: "kontakt.lesen",
      query: z.object({ status: z.enum(["neu", "beantwortet", "abgeschlossen"]).optional() }).strict(),
      handler: async ({ query, nutzer }) => {
        const status = (query as { status?: string }).status ?? null;
        const r = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query(
          `SELECT a.id, a.name, a.email, a.telefon, a.nachricht, a.status, a.erstellt,
                  COALESCE(json_agg(json_build_object('id', g.id, 'text', g.text, 'betragCent', g.betrag_cent, 'status', g.status, 'erstellt', g.erstellt)
                    ORDER BY g.erstellt) FILTER (WHERE g.id IS NOT NULL), '[]') AS angebote
           FROM anfragen a LEFT JOIN angebote g ON g.anfrage_id = a.id
           WHERE $1::text IS NULL OR a.status = $1
           GROUP BY a.id ORDER BY a.erstellt DESC LIMIT 500`, [status]));
        return { anfragen: r.rows };
      },
    },
    {
      methode: "POST", pfad: "/api/kontakt/anfragen/:id/angebot", recht: "kontakt.beantworten", body: AngebotBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const b = body as z.output<typeof AngebotBody>;
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const a = await c.query<{ name: string; email: string }>(
            "UPDATE anfragen SET status = 'beantwortet', aktualisiert = now() WHERE id = $1 AND status <> 'abgeschlossen' RETURNING name, email", [id]);
          if (!a.rows[0]) throw new HttpFehler("nicht_gefunden", "Anfrage gibt es nicht oder sie ist abgeschlossen");
          const g = await c.query<{ id: string }>(
            "INSERT INTO angebote (anfrage_id, text, betrag_cent) VALUES ($1, $2, $3) RETURNING id", [id, b.text, b.betragCent ?? null]);
          const angebotId = g.rows[0]!.id;
          await ctx.mail.senden(c, "angebot", a.rows[0].email, { name: a.rows[0].name, text: b.text, betragCent: b.betragCent ?? null }, { schluessel: `angebot-${angebotId}` });
          await ctx.audit.log(c, { aktion: "angebot_gesendet", ziel: id, details: { angebot: angebotId, betragCent: b.betragCent ?? null } });
          return new Antwort(201, { id: angebotId });
        });
      },
    },
    {
      // Der Betrieb trägt die Antwort der Person ein. Angenommen oder abgelehnt schließt die Anfrage ab.
      methode: "PUT", pfad: "/api/kontakt/angebote/:id/entscheidung", recht: "kontakt.beantworten",
      body: z.object({ status: z.enum(["angenommen", "abgelehnt"]) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const status = (body as { status: "angenommen" | "abgelehnt" }).status;
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const g = await c.query<{ anfrage_id: string }>(
            "UPDATE angebote SET status = $2, entschieden = now() WHERE id = $1 AND status = 'offen' RETURNING anfrage_id", [id, status]);
          if (!g.rows[0]) throw new HttpFehler("nicht_gefunden", "Offenes Angebot gibt es nicht");
          const anfrageId = g.rows[0].anfrage_id;
          await c.query("UPDATE anfragen SET status = 'abgeschlossen', aktualisiert = now() WHERE id = $1", [anfrageId]);
          if (status === "angenommen") await ctx.events.senden(c, "kontakt.angebot_angenommen", { angebot: id, anfrage: anfrageId });
          await ctx.audit.log(c, { aktion: status === "angenommen" ? "angebot_angenommen" : "angebot_abgelehnt", ziel: anfrageId, details: { angebot: id } });
          return { ok: true };
        });
      },
    },
  ];
}

/** Löscht Anfragen, die seit `aufbewahrungTage` nicht mehr geändert wurden (Angebote per Kaskade). Idempotent. */
export async function loescheAbgelaufene(ctx: ModulKontext<KontaktConfig>): Promise<number> {
  return db(ctx).tx(null, async (c) => {
    const r = await c.query("DELETE FROM anfragen WHERE aktualisiert < now() - make_interval(days => $1)", [ctx.config.aufbewahrungTage]);
    const n = r.rowCount ?? 0;
    if (n > 0) await ctx.audit.log(c, { aktion: "abgelaufene_geloescht", details: { anzahl: n, tage: ctx.config.aufbewahrungTage } });
    return n;
  });
}

export default defineModul({
  name: "kontakt",
  version: "0.1.0",
  zweck: "Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).",
  status: "live",
  bedarf: { ramMb: 12, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: KontaktConfig,
  rechte: ["kontakt.lesen", "kontakt.beantworten"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    bloecke: "./ui/bloecke",
    admin: "./ui/admin",
    navigation: [{ label: "Anfragen", pfad: "/admin/kontakt", recht: "kontakt.lesen" }],
  },
  events: {
    sendet: {
      "kontakt.anfrage_eingegangen": z.object({ id: z.uuid() }).strict(),
      "kontakt.angebot_angenommen": z.object({ angebot: z.uuid(), anfrage: z.uuid() }).strict(),
    },
  },
  ports: {
    // Für inhalte (U-s3): prüft die Daten von `kontakt.formular` auf einer Seite.
    bloecke_pruefen: { ein: PruefEin, aus: PruefAus, fn: (ein: z.output<typeof PruefEin>) => pruefeBloecke(ein.bloecke) },
    // Für automation: Text einer Anfrage, die das Event nur als ID meldet. Prüft keine Nutzerrechte (Aufrufer verantwortlich).
    anfrage_lesen: {
      ein: z.object({ id: z.uuid() }).strict(),
      aus: z.object({ nachricht: z.string() }).strict().nullable(),
      fn: async ({ id }: { id: string }, ctx) => {
        const r = await db(ctx as ModulKontext<KontaktConfig>).tx(null, (c) => c.query<{ nachricht: string }>("SELECT nachricht FROM anfragen WHERE id = $1", [id]));
        return r.rows[0] ? { nachricht: r.rows[0].nachricht } : null;
      },
    },
  },
  jobs: {
    // Täglich nachts (Europe/Vienna).
    "fristen-loeschen": { cron: "23 3 * * *", policy: "singleton", handler: async (_d, ctx) => { await loescheAbgelaufene(ctx as ModulKontext<KontaktConfig>); } },
  },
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
    angebot: {
      daten: AngebotMail,
      erstelle: (d: z.output<typeof AngebotMail>, ctx) => {
        const b = ctx.mail.bausteine;
        return {
          betreff: "Unser Angebot zu deiner Anfrage",
          ...ctx.mail.layout({
            titel: "Unser Angebot",
            vorschau: d.text.slice(0, 80),
            grund: "Du bekommst diese Mail, weil du uns über das Kontaktformular angefragt hast.",
            inhalt: [
              b.absatz(`Hallo ${d.name},`),
              ...d.text.split(/\n{2,}/).map((a) => b.absatz(a)),
              ...(d.betragCent !== null ? [b.fakten([["Betrag", euro.format(d.betragCent / 100)]])] : []),
              b.klein("Antworte einfach auf diese Mail, wenn du annehmen möchtest oder Fragen hast."),
            ],
          }),
        };
      },
    },
  },
  daten: [
    // Manifest ist statisch: die Frist hier ist der Standard, die wirksame steht in config.aufbewahrungTage.
    { tabelle: "anfragen", personenbezug: ["name", "email", "telefon", "nachricht"], zweck: "Anfrage beantworten", aufbewahrung: { tage: 365 } },
    { tabelle: "angebote", personenbezug: ["text", "betrag_cent"], zweck: "Angebot erstellen", aufbewahrung: { tage: 365 } },
  ],
  // Zuordnung über das Konto (nutzer_id), nicht über die Mail-Adresse: eine Adresse beweist nicht, wem sie gehört.
  export: async (personId, ctx) => {
    if (!ctx.db) return { anfragen: [] };
    const r = await ctx.db.tx(null, (c) => c.query(
      `SELECT a.id, a.name, a.email, a.telefon, a.nachricht, a.status, a.erstellt,
              COALESCE(json_agg(json_build_object('text', g.text, 'betragCent', g.betrag_cent, 'status', g.status, 'erstellt', g.erstellt)
                ORDER BY g.erstellt) FILTER (WHERE g.id IS NOT NULL), '[]') AS angebote
       FROM anfragen a LEFT JOIN angebote g ON g.anfrage_id = a.id WHERE a.nutzer_id = $1 GROUP BY a.id ORDER BY a.erstellt`, [personId]));
    return { anfragen: r.rows };
  },
  loeschen: async (personId, ctx) => {
    if (!ctx.db) return;
    // angebote hängen per ON DELETE CASCADE dran.
    await ctx.db.tx(null, (c) => c.query("DELETE FROM anfragen WHERE nutzer_id = $1", [personId]));
  },
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM anfragen LIMIT 1"));
  },
});
