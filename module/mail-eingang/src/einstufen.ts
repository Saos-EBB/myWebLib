import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sendeEntwurf } from "./freigabe";
import { db, MAX_TEXT, type Ctx } from "./kontext";

/**
 * Einstufen: jede Mail mit Status `neu` geht an den Port `automation.ausloesen` (Events tragen nur IDs, darum Port statt Hörer).
 * Der Text ist `Betreff: …` + Leerzeile + Mailtext, gekürzt auf 20 000, und wird bei der Korrektur genauso neu gebildet,
 * damit der Hash des Laufs passt. Ein Entwurf entsteht nur, wenn automation einen liefert; er wird hier gespeichert,
 * weil automation für dieselbe Mail keinen zweiten liefert.
 */
export const QUELLE = "mail-eingang";

export const einstufText = (betreff: string, text: string): string => `Betreff: ${betreff}\n\n${text}`.slice(0, MAX_TEXT);

const Ergebnis = z.object({
  lauf: z.uuid(), kategorie: z.string().nullable(), verfahren: z.enum(["regel", "modell", "fehler"]), entwurf: z.string().nullable(),
});
export type Ergebnis = z.output<typeof Ergebnis>;

interface MailZeile { id: string; absender: string; betreff: string; text: string | null; auto_antwort: boolean }

/** Eine einzige Adresse, ohne Anzeigenamen und Listen. Sonst gibt es keinen Entwurf. */
export const absenderGueltig = (a: string): boolean => z.email().safeParse(a).success;

export async function einstufen(ctx: Ctx): Promise<{ eingestuft: number }> {
  const d = db(ctx);
  const port = ctx.ports.automation?.ausloesen;
  if (!port) throw new Error("Port automation.ausloesen fehlt");
  const offen = (await d.tx(null, (c) => c.query<MailZeile>(
    "SELECT id, absender, betreff, text, auto_antwort FROM received_mails WHERE status = 'neu' ORDER BY eingegangen, id LIMIT $1", [ctx.config.proLauf]))).rows;
  let eingestuft = 0;
  for (const m of offen) {
    if (m.text === null) {
      await d.tx(null, (c) => c.query("UPDATE received_mails SET status = 'ohne_text' WHERE id = $1 AND status = 'neu'", [m.id]));
      continue;
    }
    let r: Ergebnis;
    try {
      r = Ergebnis.parse(await port({ quelle: QUELLE, ref: m.id, text: einstufText(m.betreff, m.text), erzeugen: !m.auto_antwort && absenderGueltig(m.absender) }));
    } catch (e) {
      // Bleibt `neu`, der nächste Lauf versucht es wieder. Nur die Fehlerklasse ins Log, nie Inhalt.
      ctx.log("warn", "Einstufen nicht möglich", { art: (e as Error).name });
      continue;
    }
    const entwurf = r.entwurf?.trim() ? r.entwurf.trim().slice(0, MAX_TEXT) : null;
    await d.tx(null, async (c) => {
      const u = await c.query("UPDATE received_mails SET status = $2, kategorie = $3, lauf_id = $4 WHERE id = $1 AND status = 'neu'", [m.id, r.verfahren === "fehler" ? "fehler" : "eingestuft", r.kategorie, r.lauf]);
      if (!u.rowCount) return;
      eingestuft++;
      if (entwurf === null || r.verfahren === "fehler") return;
      const id = randomUUID();
      const e = await c.query(
        "INSERT INTO outgoing_drafts (id, mail_id, empfaenger, betreff, text) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (mail_id) DO NOTHING",
        [id, m.id, m.absender, `Re: ${m.betreff}`.slice(0, 1010), entwurf]);
      if (!e.rowCount) return;
      await ctx.events.senden(c, "mail-eingang.entwurf_erstellt", { id, mail: m.id });
      // auto_send (Standard aus): der Entwurf geht ohne Freigabe in die Outbox. Schlägt das fehl, bleibt auch der Entwurf aus.
      if (ctx.config.auto_send) await sendeEntwurf(ctx, c, id, undefined, null, "auto_gesendet");
    });
  }
  ctx.log("info", "Mails eingestuft", { eingestuft });
  return { eingestuft };
}
