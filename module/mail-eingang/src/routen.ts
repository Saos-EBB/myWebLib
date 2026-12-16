import { z } from "zod";
import { HttpFehler, type Route } from "@mylib/kernel";
import { einstufText } from "./einstufen";
import { sendeEntwurf } from "./freigabe";
import { db, MAX_TEXT, type Ctx } from "./kontext";

const Uuid = z.uuid();
const uuid = (v: string | undefined): string => {
  const r = Uuid.safeParse(v);
  if (!r.success) throw new HttpFehler("ungueltig", "ID ungültig");
  return r.data;
};

const ListeQuery = z.object({
  status: z.enum(["neu", "eingestuft", "fehler", "ohne_text"]).optional(),
  kategorie: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100).optional(),
  vor: z.string().regex(/^[A-Za-z0-9_-]{20,200}$/).optional(),
}).strict();
const KategorieBody = z.object({ kategorie: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100) }).strict();

const FreigabeBody = z.object({ text: z.string().min(1).max(MAX_TEXT).optional() }).strict();

const SEITE = 50;
// Blätterzeiger: ISO-Zeit mit Mikrosekunden + ID, base64url. Der Zeiger kommt vom Client und wird wie jede Eingabe geprüft.
const zeiger = (iso: string, id: string) => Buffer.from(`${iso}|${id}`).toString("base64url");
const Zeiger = z.string().transform((s) => Buffer.from(s, "base64url").toString("utf8")).pipe(
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f-]{36}$/).transform((s) => s.split("|") as [string, string]));

export function routen(ctx: Ctx): Route<any, any>[] {
  const nutzerId = (n: { id: string } | null | undefined) => n?.id ?? null;
  return [
    {
      // Posteingang: ohne Volltext. Neueste zuerst, 50 je Seite, Blättern mit `vor`.
      methode: "GET", pfad: "/api/mail-eingang", recht: "mail-eingang.lesen", query: ListeQuery,
      handler: async ({ query, nutzer }) => {
        const q = query as z.output<typeof ListeQuery>;
        let vor: [string, string] | null = null;
        if (q.vor !== undefined) {
          const z = Zeiger.safeParse(q.vor);
          if (!z.success) throw new HttpFehler("ungueltig", "Blätterzeiger ungültig");
          vor = z.data;
        }
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT m.id, m.absender, m.betreff, m.kategorie, m.eingegangen, m.status, m.aktion,
                  CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object('id', d.id, 'status', d.status) END AS entwurf,
                  to_char(m.eingegangen AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor
             FROM received_mails m LEFT JOIN outgoing_drafts d ON d.mail_id = m.id
            WHERE ($1::text IS NULL OR m.status = $1) AND ($2::text IS NULL OR m.kategorie = $2)
              AND ($3::timestamptz IS NULL OR (m.eingegangen, m.id) < ($3::timestamptz, $4::uuid))
            ORDER BY m.eingegangen DESC, m.id DESC LIMIT ${SEITE + 1}`,
          [q.status ?? null, q.kategorie ?? null, vor?.[0] ?? null, vor?.[1] ?? null]));
        const seite = r.rows.slice(0, SEITE);
        const letzte = seite.at(-1);
        return {
          mails: seite.map(({ cursor: _c, ...rest }) => rest),
          weiter: r.rows.length > SEITE && letzte ? zeiger(letzte.cursor as string, letzte.id as string) : null,
          // Nur für den Hinweis in der Verwaltung: ob Antworten ohne Freigabe rausgehen.
          autoSend: ctx.config.auto_send,
        };
      },
    },
    {
      // Eine Mail mit Text und Entwurf (für die Freigabe-Seite).
      methode: "GET", pfad: "/api/mail-eingang/:id", recht: "mail-eingang.lesen",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT m.id, m.absender, m.betreff, m.text, m.kategorie, m.eingegangen, m.status, m.aktion, m.auto_antwort AS "autoAntwort",
                  CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object('id', d.id, 'status', d.status, 'empfaenger', d.empfaenger, 'betreff', d.betreff, 'text', d.text) END AS entwurf
             FROM received_mails m LEFT JOIN outgoing_drafts d ON d.mail_id = m.id WHERE m.id = $1`, [id]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Mail gibt es nicht");
        return { ...r.rows[0], autoSend: ctx.config.auto_send };
      },
    },
    {
      // Menschliche Korrektur der Kategorie → automation.korrigieren (Feedback-Schleife), danach zieht die Mail nach.
      methode: "POST", pfad: "/api/mail-eingang/:id/kategorie", recht: "mail-eingang.freigeben", body: KategorieBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const { kategorie } = body as z.output<typeof KategorieBody>;
        const m = (await db(ctx).tx(nutzerId(nutzer), (c) => c.query<{ betreff: string; text: string | null; lauf_id: string | null }>(
          "SELECT betreff, text, lauf_id FROM received_mails WHERE id = $1", [id]))).rows[0];
        if (!m) throw new HttpFehler("nicht_gefunden", "Mail gibt es nicht");
        if (m.lauf_id === null || m.text === null) throw new HttpFehler("konflikt", "Die Mail wurde nicht eingestuft");
        const port = ctx.ports.automation?.korrigieren;
        if (!port) throw new HttpFehler("intern", "automation nicht verfügbar");
        try {
          await port({ lauf: m.lauf_id, kategorie, text: einstufText(m.betreff, m.text) });
        } catch (e) {
          // Keine Einzelheiten des Anbieters nach außen: unbekannte Kategorie und Textabweichung sind die erwartbaren Fälle.
          ctx.log("warn", "Korrektur abgelehnt", { art: (e as Error).name });
          throw (e as { status?: number }).status === 409
            ? new HttpFehler("konflikt", "Die Kategorie kann nicht gesetzt werden")
            : new HttpFehler("ungueltig", "Kategorie ungültig");
        }
        return db(ctx).tx(nutzerId(nutzer), async (c) => {
          await c.query("UPDATE received_mails SET kategorie = $2 WHERE id = $1", [id, kategorie]);
          await ctx.audit.log(c, { aktion: "kategorie_korrigiert", ziel: id, details: { nach: kategorie } });
          return { kategorie };
        });
      },
    },
    {
      // Freigabe: bearbeiteter Text gewinnt. Statuswechsel und Einreihen in die Outbox in einer Transaktion; zweimal freigeben → 409.
      methode: "POST", pfad: "/api/mail-eingang/entwuerfe/:id/freigeben", recht: "mail-eingang.freigeben", body: FreigabeBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const { text } = body as z.output<typeof FreigabeBody>;
        await db(ctx).tx(nutzerId(nutzer), (c) => sendeEntwurf(ctx, c, id, text, nutzerId(nutzer), "entwurf_freigegeben"));
        return { id, status: "gesendet" };
      },
    },
    {
      // Art. 17 auf Zuruf: Absender sind Dritte ohne Nutzer-ID, `export`/`loeschen` greifen nicht. Der Entwurf geht per CASCADE mit.
      methode: "DELETE", pfad: "/api/mail-eingang/:id", recht: "mail-eingang.freigeben",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        return db(ctx).tx(nutzerId(nutzer), async (c) => {
          const r = await c.query("DELETE FROM received_mails WHERE id = $1", [id]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Mail gibt es nicht");
          await ctx.audit.log(c, { aktion: "mail_geloescht", ziel: id });
          return { ok: true };
        });
      },
    },
  ];
}
