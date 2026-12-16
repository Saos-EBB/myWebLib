import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";

/**
 * Modul `newsletter`: Double Opt-in, Abmelden mit einem Klick (Handoff docs/kernel/module/newsletter.md).
 * Schritt 1: Anmelden, Bestätigen, Abmelden (RFC 8058).
 * Schritt 2: Bestätigen/Abmelden per Seite + POST (Mail-Scanner öffnen Links vorab), Ausgaben, Versand-Job in Stapeln
 * mit List-Unsubscribe-Headern (k10).
 * Herkunft: S2 newsletter.module.ts (Idee), Reusable abmelden-mit-einem-klick-rfc8058.
 */

export const NewsletterConfig = z.object({
  /** Öffentliche Adresse der Seite, z. B. https://example.at. Daraus werden die Links in den Mails. */
  basisUrl: z.url().refine((u) => u.startsWith("https://") || /^http:\/\/localhost(:\d+)?$/.test(u.replace(/\/$/, "")), "nur https (lokal http://localhost)").transform((u) => u.replace(/\/$/, "")),
  /** Wie lange ein Bestätigungslink gilt. */
  bestaetigenStunden: z.number().int().min(1).max(24 * 14).default(72),
  /** Empfänger je Transaktion beim Versand. */
  stapel: z.number().int().min(1).max(5000).default(200),
}).strict();
export type NewsletterConfig = z.output<typeof NewsletterConfig>;

/** Frühestens dann eine neue Bestätigungsmail an dieselbe Adresse (Schutz vor Mail-Bombing über das Formular). */
export const ERNEUT_NACH_MINUTEN = 10;

const TOKEN = /^[0-9a-f]{64}$/;
const sha = (t: string) => createHash("sha256").update(t).digest();
const neuesToken = () => randomBytes(32).toString("hex");

const Bestaetigen = z.object({ link: z.url() }).strict();
const AusgabeMail = z.object({ betreff: z.string(), text: z.string(), abmeldeLink: z.url() }).strict();
const AusgabeBody = z.object({ betreff: z.string().trim().min(1).max(200).regex(/^[^\p{Cc}]*$/u, "keine Zeilenumbrüche"), text: z.string().trim().min(1).max(50000) }).strict();

function db(ctx: ModulKontext<NewsletterConfig>) {
  if (!ctx.db) throw new HttpFehler("intern", "newsletter läuft ohne DB");
  return ctx.db;
}

/** Kleine Seite ohne Skript. `knopf`: Formular, das per POST an dieselbe Adresse schickt (Feld wie RFC 8058). Nur feste Texte, nichts vom Nutzer. */
function seite(status: number, titel: string, text: string, knopf?: { label: string; feld: string }): Antwort {
  const form = knopf ? `<form method="post"><input type="hidden" name="${knopf.feld.split("=")[0]}" value="${knopf.feld.split("=")[1]}"><button type="submit">${knopf.label}</button></form>` : "";
  const html = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${titel}</title><main><h1>${titel}</h1><p>${text}</p>${form}</main></html>`;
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
      // Link aus der Mail: nur eine Seite mit Knopf. Mail-Scanner öffnen Links vorab, darum bestätigt erst der POST.
      methode: "GET", pfad: "/api/newsletter/bestaetigen/:token", oeffentlich: true, rate: { max: 30, fensterSek: 600 },
      handler: ({ params }) => TOKEN.test(params.token ?? "")
        ? seite(200, "Anmeldung bestätigen", "Ein Klick, dann bekommst du unseren Newsletter.", { label: "Anmeldung bestätigen", feld: "bestaetigen=ja" })
        : seite(400, "Link ungültig", "Der Bestätigungslink ist unvollständig. Bitte melde dich neu an."),
    },
    {
      // Einmal gültig, läuft nach bestaetigenStunden ab.
      methode: "POST", pfad: "/api/newsletter/bestaetigen/:token", oeffentlich: true, rate: { max: 30, fensterSek: 600 },
      roh: { maxBytes: 256, typen: ["application/x-www-form-urlencoded"] },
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
      // Abmelde-Link für Menschen (sichtbar in jeder Ausgabe): Seite mit Knopf, der wie ein Mail-Programm per POST abmeldet.
      methode: "GET", pfad: "/api/newsletter/abmelden/:token", oeffentlich: true, rate: { max: 30, fensterSek: 600 },
      handler: ({ params }) => TOKEN.test(params.token ?? "")
        ? seite(200, "Newsletter abbestellen", "Ein Klick, dann bekommst du keine Ausgaben mehr.", { label: "Abmelden", feld: "List-Unsubscribe=One-Click" })
        : seite(400, "Link ungültig", "Der Abmeldelink ist unvollständig."),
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
        return seite(200, "Abgemeldet", "Du bekommst keine Ausgaben mehr. Deine Adresse ist gelöscht.");
      },
    },
    {
      methode: "GET", pfad: "/api/newsletter/abonnenten", recht: "newsletter.senden",
      handler: async ({ nutzer }) => {
        const r = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query("SELECT email, status, angefragt, bestaetigt_am FROM abonnenten ORDER BY angefragt DESC LIMIT 5000"));
        return { abonnenten: r.rows, bestaetigt: r.rows.filter((x) => x.status === "bestaetigt").length };
      },
    },
    {
      methode: "GET", pfad: "/api/newsletter/ausgaben", recht: "newsletter.senden",
      handler: async ({ nutzer }) => {
        const r = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query("SELECT id, betreff, erstellt, versendet, empfaenger FROM ausgaben ORDER BY erstellt DESC LIMIT 200"));
        return { ausgaben: r.rows };
      },
    },
    {
      // Legt die Ausgabe an und stößt den Versand an. Geht der Job verloren, schickt ein zweites Anstoßen nichts doppelt.
      methode: "POST", pfad: "/api/newsletter/ausgaben", recht: "newsletter.senden", body: AusgabeBody,
      handler: async ({ body, nutzer }) => {
        const b = body as z.output<typeof AusgabeBody>;
        const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<{ id: string }>("INSERT INTO ausgaben (betreff, text) VALUES ($1, $2) RETURNING id", [b.betreff, b.text]);
          const id = r.rows[0]!.id;
          await ctx.audit.log(c, { aktion: "ausgabe_angelegt", ziel: id, details: { betreff: b.betreff } });
          return id;
        });
        await ctx.jobs.senden("versand", { ausgabe: id }, { schluessel: id });
        return new Antwort(202, { id });
      },
    },
  ];
}

/** Schickt eine Ausgabe an alle bestätigten Abonnenten, in Stapeln. Idempotent über den Mail-Schlüssel je Empfänger. */
export async function versende(ausgabeId: string, ctx: ModulKontext<NewsletterConfig>): Promise<number> {
  const d = db(ctx);
  const a = (await d.tx(null, (c) => c.query<{ betreff: string; text: string }>("SELECT betreff, text FROM ausgaben WHERE id = $1", [ausgabeId]))).rows[0];
  if (!a) throw new Error(`Ausgabe ${ausgabeId} gibt es nicht`);
  let cursor = "00000000-0000-0000-0000-000000000000";
  let n = 0;
  for (;;) {
    const stapel = await d.tx(null, async (c) => {
      const r = await c.query<{ id: string; email: string; abmelde_token: string }>(
        "SELECT id, email, abmelde_token FROM abonnenten WHERE status = 'bestaetigt' AND id > $1 ORDER BY id LIMIT $2", [cursor, ctx.config.stapel]);
      for (const x of r.rows) {
        const abmeldeLink = `${ctx.config.basisUrl}/api/newsletter/abmelden/${x.abmelde_token}`;
        await ctx.mail.senden(c, "ausgabe", x.email, { betreff: a.betreff, text: a.text, abmeldeLink }, { schluessel: `ausgabe-${ausgabeId}-${x.id}` });
      }
      return r.rows;
    });
    n += stapel.length;
    if (stapel.length < ctx.config.stapel) break;
    cursor = stapel.at(-1)!.id;
  }
  await d.tx(null, (c) => c.query("UPDATE ausgaben SET versendet = COALESCE(versendet, now()), empfaenger = $2 WHERE id = $1", [ausgabeId, n]));
  return n;
}

export default defineModul({
  name: "newsletter",
  version: "0.1.0",
  zweck: "Newsletter mit Double Opt-in, Abmelden mit einem Klick.",
  status: "live",
  bedarf: { ramMb: 15, cpuKerne: 0.3, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: NewsletterConfig,
  rechte: ["newsletter.senden"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    bloecke: "./ui/bloecke",
    admin: "./ui/admin",
    navigation: [{ label: "Newsletter", pfad: "/admin/newsletter", recht: "newsletter.senden" }],
  },
  events: { sendet: { "newsletter.angemeldet": z.object({ id: z.uuid() }).strict() } },
  jobs: {
    versand: {
      policy: "short",
      versuche: 5,
      handler: async (daten, ctx) => { await versende(z.object({ ausgabe: z.uuid() }).parse(daten).ausgabe, ctx as ModulKontext<NewsletterConfig>); },
    },
  },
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
    ausgabe: {
      daten: AusgabeMail,
      erstelle: (d: z.output<typeof AusgabeMail>, ctx) => ({
        betreff: d.betreff,
        ...ctx.mail.layout({
          titel: d.betreff,
          vorschau: d.text.slice(0, 80),
          grund: "Du bekommst diese Mail, weil du unseren Newsletter abonniert und bestätigt hast.",
          inhalt: [
            ...d.text.split(/\n{2,}/).map((x) => ctx.mail.bausteine.absatz(x)),
            ctx.mail.bausteine.klein(`Abmelden: ${d.abmeldeLink}`),
          ],
        }),
        // RFC 2369 + 8058: Mail-Programme zeigen „Abbestellen“ und schicken den POST selbst.
        header: { "List-Unsubscribe": `<${d.abmeldeLink}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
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
