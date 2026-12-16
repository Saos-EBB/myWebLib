import type { PoolClient } from "pg";
import { z } from "zod";
import { HttpFehler } from "@mylib/kernel";
import type { Ctx } from "./kontext";
import { MAX_TEXT } from "./kontext";

/**
 * Senden nur über die Kernel-Outbox (`ctx.mail`), in derselben Transaktion wie die Statusänderung:
 * schlägt das Einreihen fehl, bleibt der Entwurf `offen` und es geht nichts raus. Die Doppelversand-Sperre des Kernels
 * (`antwort-<Entwurf-ID>`) macht zweites Freigeben (auch gleichzeitig) zu genau einer Mail; das bedingte UPDATE sagt dem Zweiten 409.
 */
export const AntwortDaten = z.object({ betreff: z.string().min(1).max(1010), text: z.string().min(1).max(MAX_TEXT) }).strict();

/** Zeilenumbrüche und Steuerzeichen aus Betreffzeilen (Header-Injection über entschlüsselte Subjects). */
export const einzeilig = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/**
 * Stellt den Entwurf in die Outbox. `akteur` ist nur für `freigegeben_von`; im Audit steht der Akteur der Transaktion
 * (`auto_gesendet` läuft ohne Nutzer). Wirft HttpFehler konflikt, wenn der Entwurf nicht mehr `offen` ist.
 */
export async function sendeEntwurf(ctx: Ctx, c: PoolClient, id: string, text: string | undefined, akteur: string | null, aktion: "entwurf_freigegeben" | "auto_gesendet"): Promise<void> {
  const r = await c.query<{ empfaenger: string; betreff: string; text: string }>(
    `UPDATE outgoing_drafts SET status = 'gesendet', text = COALESCE($2, text), freigegeben_von = $3, freigegeben = now()
      WHERE id = $1 AND status = 'offen' RETURNING empfaenger, betreff, text`, [id, text ?? null, akteur]);
  if (!r.rows[0]) {
    const da = await c.query("SELECT 1 FROM outgoing_drafts WHERE id = $1", [id]);
    throw da.rowCount ? new HttpFehler("konflikt", "Der Entwurf wurde schon gesendet") : new HttpFehler("nicht_gefunden", "Entwurf gibt es nicht");
  }
  const e = r.rows[0];
  await ctx.mail.senden(c, "antwort", e.empfaenger, { betreff: einzeilig(e.betreff) || "Antwort", text: e.text }, { schluessel: `antwort-${id}` });
  await ctx.audit.log(c, { aktion, ziel: id });
}
