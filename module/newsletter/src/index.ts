import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";

/**
 * Modul `newsletter`: Double Opt-in, Abmelden mit einem Klick (Handoff docs/kernel/module/newsletter.md).
 * Schritt 1: Anmelden, Bestätigen, Abmelden (RFC 8058). Ausgaben und Versand-Job: Schritt 2.
 * Herkunft: S2 newsletter.module.ts (Idee), Reusable abmelden-mit-einem-klick-rfc8058.
 */

export const NewsletterConfig = z.object({
  /** Öffentliche Adresse der Seite, z. B. https://example.at. Daraus werden die Links in den Mails. */
  basisUrl: z.url().refine((u) => u.startsWith("https://") || /^http:\/\/localhost(:\d+)?$/.test(u.replace(/\/$/, "")), "nur https (lokal http://localhost)").transform((u) => u.replace(/\/$/, "")),
  /** Wie lange ein Bestätigungslink gilt. */
  bestaetigenStunden: z.number().int().min(1).max(24 * 14).default(72),
}).strict();
export type NewsletterConfig = z.output<typeof NewsletterConfig>;

/** Frühestens dann eine neue Bestätigungsmail an dieselbe Adresse (Schutz vor Mail-Bombing über das Formular). */
export const ERNEUT_NACH_MINUTEN = 10;

const TOKEN = /^[0-9a-f]{64}$/;
const sha = (t: string) => createHash("sha256").update(t).digest();
const neuesToken = () => randomBytes(32).toString("hex");

const Bestaetigen = z.object({ link: z.url() }).strict();

function db(ctx: ModulKontext<NewsletterConfig>) {
  if (!ctx.db) throw new HttpFehler("intern", "newsletter läuft ohne DB");
  return ctx.db;
}

function seite(status: number, titel: string, text: string): Antwort {
  const html = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titel}</title><main><h1>${titel}</h1><p>${text}</p></main></html>`;
  return new Antwort(status, Buffer.from(html), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
}

function routen(ctx: ModulKontext<NewsletterConfig>): Route<any, any>[] {
  return [
    {
      methode: "POST", pfad: "/api/newsletter/anmelden", oeffentlich: true, altcha: true, rate: { max: 5, fensterSek: 600 },
      body: z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(320)) }).strict(),
      handler: async ({ body, nutzer }) => {
        const email = (body as { email: string }).email;
        const token = neuesToken();
        await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          // Eine Zeile je Adresse. Bestätigt: nichts tun. Wartend: neues Token, aber höchstens alle ERNEUT_NACH_MINUTEN.
          const r = await c.query<{ id: string }>(
            `INSERT INTO abonnenten (email, bestaetigen_hash, abmelde_token, nutzer_id) VALUES ($1, $2, $3, $4)
             ON CONFLICT (email) DO UPDATE SET bestaetigen_hash = EXCLUDED.bestaetigen_hash, angefragt = now(),
               nutzer_id = COALESCE(abonnenten.nutzer_id, EXCLUDED.nutzer_id)
             WHERE abonnenten.status = 'wartet' AND abonnenten.angefragt < now() - make_interval(mins => $5)
             RETURNING id`,
            [email, sha(token), neuesToken(), nutzer?.id ?? null, ERNEUT_NACH_MINUTEN],
          );
          if (!r.rows[0]) return;
          const link = `${ctx.config.basisUrl}/api/newsletter/bestaetigen/${token}`;
          await ctx.mail.senden(c, "bestaetigen", email, { link }, { schluessel: `bestaetigen-${sha(token).toString("hex").slice(0, 32)}` });
        });
        // Gleiche Antwort für neu, wartend und schon bestätigt: verrät nicht, wer abonniert ist.
        return new Antwort(202, { ok: true });
      },
    },
    {
      // GET, weil der Link aus der Mail kommt. Einmal gültig, läuft nach bestaetigenStunden ab.
      methode: "GET", pfad: "/api/newsletter/bestaetigen/:token", oeffentlich: true, rate: { max: 30, fensterSek: 600 },
      handler: async ({ params }) => {
        const token = params.token ?? "";
        if (!TOKEN.test(token)) return seite(400, "Link ungültig", "Der Bestätigungslink ist unvollständig. Bitte melde dich neu an.");
        const id = await db(ctx).tx(null, async (c) => {
          const r = await c.query<{ id: string }>(
            `UPDATE abonnenten SET status = 'bestaetigt', bestaetigt_am = now(), bestaetigen_hash = NULL
             WHERE bestaetigen_hash = $1 AND status = 'wartet' AND angefragt > now() - make_interval(hours => $2)
             RETURNING id`,
            [sha(token), ctx.config.bestaetigenStunden],
          );
          const id = r.rows[0]?.id;
          if (id) await ctx.events.senden(c, "newsletter.angemeldet", { id });
          return id;
        });
        if (!id) return seite(410, "Link abgelaufen", "Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte melde dich neu an.");
        return seite(200, "Anmeldung bestätigt", "Danke! Du bekommst ab jetzt unseren Newsletter. Abmelden geht mit einem Klick in jeder Ausgabe.");
      },
    },
    {
      // RFC 8058: Mail-Programme schicken POST mit "List-Unsubscribe=One-Click" (Formular-Kodierung, ohne Cookies).
      methode: "POST", pfad: "/api/newsletter/abmelden/:token", oeffentlich: true, rate: { max: 30, fensterSek: 600 },
      roh: { maxBytes: 1024, typen: ["application/x-www-form-urlencoded", "multipart/form-data"] },
      handler: async ({ params, body }) => {
        if (!(body as Buffer).toString("utf8").includes("List-Unsubscribe=One-Click")) throw new HttpFehler("ungueltig", "List-Unsubscribe=One-Click fehlt");
        const token = params.token ?? "";
        // Unbekannt oder schon abgemeldet: trotzdem 200, Abmelden ist idempotent.
        if (TOKEN.test(token)) await db(ctx).tx(null, (c) => c.query("DELETE FROM abonnenten WHERE abmelde_token = $1", [token]));
        return { ok: true };
      },
    },
  ];
}

export default defineModul({
  name: "newsletter",
  version: "0.1.0",
  zweck: "Newsletter mit Double Opt-in, Abmelden mit einem Klick.",
  braucht: [],
  config: NewsletterConfig,
  rechte: ["newsletter.senden"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  events: { sendet: { "newsletter.angemeldet": z.object({ id: z.uuid() }).strict() } },
  mails: {
    bestaetigen: {
      daten: Bestaetigen,
      erstelle: (d: z.output<typeof Bestaetigen>, ctx) => ({
        betreff: "Bitte bestätige deine Newsletter-Anmeldung",
        ...ctx.mail.layout({
          titel: "Newsletter bestätigen",
          vorschau: "Ein Klick, dann bist du angemeldet.",
          grund: "Du bekommst diese Mail, weil jemand diese Adresse für unseren Newsletter eingetragen hat. Warst du das nicht, ignoriere sie einfach.",
          inhalt: [
            ctx.mail.bausteine.absatz("Bitte bestätige, dass du unseren Newsletter bekommen möchtest."),
            ctx.mail.bausteine.knopf(d.link, "Anmeldung bestätigen"),
            ctx.mail.bausteine.klein("Ohne Bestätigung schicken wir dir nichts."),
          ],
        }),
      }),
    },
  },
  daten: [
    { tabelle: "abonnenten", personenbezug: ["email", "bestaetigt_am"], zweck: "Newsletter-Versand", aufbewahrung: "bis-loeschung" },
  ],
  // Zuordnung über das Konto (nutzer_id), nicht über die Mail-Adresse. Wer ohne Konto abonniert, meldet sich per Link ab.
  export: async (personId, ctx) => {
    if (!ctx.db) return { abonnements: [] };
    const r = await ctx.db.tx(null, (c) => c.query("SELECT email, status, angefragt, bestaetigt_am FROM abonnenten WHERE nutzer_id = $1", [personId]));
    return { abonnements: r.rows };
  },
  loeschen: async (personId, ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("DELETE FROM abonnenten WHERE nutzer_id = $1", [personId]));
  },
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM abonnenten LIMIT 1"));
  },
});
