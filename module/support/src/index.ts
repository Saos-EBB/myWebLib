import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `support` (Handoff docs/kernel/module/support.md): Tickets und Antworten (Schritt 1), Mail bei Antwort (Schritt 2).
 * Gäste dürfen ein Ticket anlegen: wer gesperrt ist, kommt nicht mehr ins Konto (Herkunft: S4 core/support, Kontakt vom Login).
 * Die Antwort des Teams geht als Mail an die Adresse im Ticket, auch an Gäste: die können das Ticket nicht lesen.
 */

export const BEARBEITEN = "support.bearbeiten";
const KATEGORIE = /^[a-z][a-z0-9_]{0,29}$/;

export const SupportConfig = z.object({
  kategorien: z.array(z.string().regex(KATEGORIE)).min(1).default(["konto", "zahlung", "technik", "sonstiges"]),
  /** Neue Tickets pro Stunde und IP (Gäste und Angemeldete). */
  ticketsProStunde: z.number().int().positive().default(5),
}).strict();
export type SupportConfig = z.output<typeof SupportConfig>;

export const AntwortMail = z.object({ betreff: z.string(), text: z.string() }).strict();
export const AntwortEvent = z.object({ ticketId: z.uuid(), userId: z.uuid() }).strict();

/** Geschlossene Tickets werden nach so vielen Tagen gelöscht (Handoff: Vorschlag 12 Monate nach Abschluss). */
export const AUFBEWAHRUNG_TAGE = 365;

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const Text = z.string().trim().min(1).max(5000);

function db(ctx: ModulKontext<SupportConfig>) {
  if (!ctx.db) throw new Error("support braucht eine Datenbank");
  return ctx.db;
}

const TICKET = `id, user_id AS "userId", email, kategorie, betreff, status, erstellt, geaendert, geschlossen`;

interface Ticket { id: string; userId: string | null; status: string }

/** Ticket laden, wenn `nutzer` es sehen darf: eigenes oder mit Recht. Sonst 404 (verrät nicht, dass es existiert). */
async function sichtbar(c: PoolClient, id: string, nutzer: Nutzer | null): Promise<Ticket & Record<string, unknown>> {
  const p = z.uuid().safeParse(id);
  if (!p.success || !nutzer) throw new HttpFehler(nutzer ? "nicht_gefunden" : "nicht_angemeldet", nutzer ? "Ticket nicht gefunden" : "Anmeldung nötig");
  const { rows } = await c.query<Ticket>(`SELECT ${TICKET} FROM tickets WHERE id = $1 FOR UPDATE`, [p.data]);
  const t = rows[0];
  if (!t || (t.userId !== nutzer.id && !nutzer.rechte.has(BEARBEITEN))) throw new HttpFehler("nicht_gefunden", "Ticket nicht gefunden");
  return t as Ticket & Record<string, unknown>;
}

async function entfernen(ctx: ModulKontext<SupportConfig>, id: string) {
  await db(ctx).tx(null, (c) => c.query("DELETE FROM tickets WHERE user_id = $1", [id]));
}

export default defineModul({
  name: "support",
  version: "0.1.0",
  zweck: "Support-Tickets zwischen Nutzer und Betreiber.",
  status: "live",
  bedarf: { ramMb: 4, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: SupportConfig,
  rechte: [BEARBEITEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", admin: "./ui/admin", navigation: [{ label: "Support", pfad: "/support" }] },
  mails: {
    antwort: {
      daten: AntwortMail,
      erstelle: (d: z.output<typeof AntwortMail>, ctx) => ({
        betreff: `Antwort auf deine Anfrage: ${d.betreff}`,
        ...ctx.mail.layout({
          titel: "Antwort vom Support",
          vorschau: d.text.slice(0, 90),
          oberzeile: d.betreff,
          inhalt: d.text.split(/\n{2,}/).map((a) => ctx.mail.bausteine.absatz(a)),
          grund: "Du bekommst diese Mail, weil du uns eine Support-Anfrage geschickt hast.",
        }),
      }),
    },
  },
  events: {
    // Für benachrichtigungen; nur bei Tickets mit Konto (Gäste haben keine ID).
    sendet: { "support.antwort": AntwortEvent },
    hoert: {
      // Idempotent. Gast-Tickets (ohne user_id) hängen an keiner Konto-ID und laufen über die Aufbewahrung aus.
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
    },
  },
  jobs: {
    "alte-tickets-loeschen": {
      cron: "29 3 * * *",
      handler: async (_d, ctx) => {
        await db(ctx).tx(null, (c) => c.query("DELETE FROM tickets WHERE status = 'geschlossen' AND geschlossen < now() - make_interval(days => $1)", [AUFBEWAHRUNG_TAGE]));
      },
    },
  },
  daten: [
    { tabelle: "tickets", personenbezug: ["user_id", "email", "betreff"], zweck: "Support", aufbewahrung: { tage: AUFBEWAHRUNG_TAGE } },
    { tabelle: "nachrichten", personenbezug: ["von", "text"], zweck: "Support", aufbewahrung: { tage: AUFBEWAHRUNG_TAGE } },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const tickets = (await c.query(`SELECT ${TICKET} FROM tickets WHERE user_id = $1 ORDER BY erstellt`, [id])).rows;
    const nachrichten = (await c.query(
      `SELECT n.ticket_id AS "ticketId", n.vom_team AS "vomTeam", n.text, n.erstellt FROM nachrichten n JOIN tickets t ON t.id = n.ticket_id
        WHERE t.user_id = $1 ORDER BY n.erstellt`, [id])).rows;
    return { tickets, nachrichten };
  }),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM tickets LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/support/kategorien", oeffentlich: true,
      handler: async () => ({ kategorien: ctx.config.kategorien }),
    },
    {
      // Öffentlich: auch ohne Konto (gesperrt, Passwort vergessen). Angemeldet hängt das Ticket am Konto.
      // Altcha + Grenze: öffentlich und die Antwort geht per Mail an die eingegebene Adresse (Spam, Mail-Bombing).
      methode: "POST", pfad: "/api/support", oeffentlich: true, altcha: true, rate: { max: ctx.config.ticketsProStunde, fensterSek: 3600 },
      body: z.object({ email: Email, kategorie: z.string().regex(KATEGORIE), betreff: z.string().trim().min(1).max(200), text: Text }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!ctx.config.kategorien.includes(body.kategorie)) throw new HttpFehler("ungueltig", "Unbekannte Kategorie");
        const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const t = await c.query<{ id: string }>(
            "INSERT INTO tickets (user_id, email, kategorie, betreff) VALUES ($1, $2, $3, $4) RETURNING id",
            [nutzer?.id ?? null, body.email, body.kategorie, body.betreff]);
          await c.query("INSERT INTO nachrichten (ticket_id, von, vom_team, text) VALUES ($1, $2, false, $3)", [t.rows[0]!.id, nutzer?.id ?? null, body.text]);
          return t.rows[0]!.id;
        });
        // Gäste bekommen die ID nicht: sie können das Ticket ohnehin nicht lesen, Antworten kommen per Mail.
        return new Antwort(201, nutzer ? { id } : { angelegt: true });
      },
    },
    {
      // Eigene Tickets; mit support.bearbeiten und ?alle=1 alle (Filter status).
      methode: "GET", pfad: "/api/support", oeffentlich: true,
      query: z.object({ alle: z.literal("1").optional(), status: z.enum(["offen", "beantwortet", "geschlossen"]).optional() }).strict(),
      handler: async ({ query, nutzer }) => {
        if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const alle = query.alle === "1";
        if (alle && !nutzer.rechte.has(BEARBEITEN)) throw new HttpFehler("verboten", `Recht fehlt: ${BEARBEITEN}`);
        const { rows } = await db(ctx).tx(nutzer.id, (c) => c.query(
          `SELECT ${TICKET} FROM tickets WHERE ($1 OR user_id = $2) AND ($3::text IS NULL OR status = $3) ORDER BY geaendert DESC LIMIT 200`,
          [alle, nutzer.id, query.status ?? null]));
        return { tickets: rows };
      },
    },
    {
      methode: "GET", pfad: "/api/support/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => db(ctx).tx(nutzer?.id ?? null, async (c) => {
        const ticket = await sichtbar(c, params.id!, nutzer);
        const nachrichten = (await c.query(
          `SELECT id, vom_team AS "vomTeam", text, erstellt FROM nachrichten WHERE ticket_id = $1 ORDER BY erstellt`, [ticket.id])).rows;
        return { ticket, nachrichten };
      }),
    },
    {
      // Team antwortet → beantwortet; Person antwortet → wieder offen. Geschlossene nehmen nichts mehr an.
      methode: "POST", pfad: "/api/support/:id/antwort", oeffentlich: true,
      body: z.object({ text: Text }).strict(),
      handler: async ({ params, body, nutzer }) => db(ctx).tx(nutzer?.id ?? null, async (c) => {
        const t = await sichtbar(c, params.id!, nutzer);
        const team = t.userId !== nutzer!.id;
        if (t.status === "geschlossen") throw new HttpFehler("ungueltig", "Ticket ist geschlossen");
        const n = await c.query<{ id: string }>("INSERT INTO nachrichten (ticket_id, von, vom_team, text) VALUES ($1, $2, $3, $4) RETURNING id", [t.id, nutzer!.id, team, body.text]);
        await c.query("UPDATE tickets SET status = $2, geaendert = now() WHERE id = $1", [t.id, team ? "beantwortet" : "offen"]);
        if (team) {
          await ctx.audit.log(c, { aktion: "geantwortet", ziel: t.id });
          // In derselben tx: Rollback = keine Mail, kein Event. Schlüssel = Nachricht, also höchstens eine Mail je Antwort.
          await ctx.mail.senden(c, "antwort", t.email as string, { betreff: t.betreff as string, text: body.text }, { schluessel: `antwort:${n.rows[0]!.id}` });
          if (t.userId) await ctx.events.senden(c, "support.antwort", { ticketId: t.id, userId: t.userId });
        }
        return new Antwort(201, { status: team ? "beantwortet" : "offen" });
      }),
    },
    {
      methode: "POST", pfad: "/api/support/:id/schliessen", oeffentlich: true,
      handler: async ({ params, nutzer }) => db(ctx).tx(nutzer?.id ?? null, async (c) => {
        const t = await sichtbar(c, params.id!, nutzer);
        // Bedingter Übergang: zweimal schließen ändert nichts (Reusable sql-guarded-statusuebergang, nur Idee).
        await c.query("UPDATE tickets SET status = 'geschlossen', geschlossen = now(), geaendert = now() WHERE id = $1 AND status <> 'geschlossen'", [t.id]);
        if (t.userId !== nutzer!.id) await ctx.audit.log(c, { aktion: "geschlossen", ziel: t.id });
        return undefined;
      }),
    },
  ],
});
