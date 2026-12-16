import type { PoolClient } from "pg";
import { z } from "zod";
import type { Ctx, AuftragZeile } from "./zuweisen";
import { AUFTRAG_SPALTEN, auftragSperren, auftragsText, db, sperre, uebergang, waehle, zuweisen } from "./zuweisen";

/**
 * Einstufen über den Port `automation.ausloesen` (KI nur hier, nie beim Zuweisen). `quelle = auftraege`, `ref = Auftrags-ID`:
 * dasselbe Paar liefert denselben Lauf, ein zweiter Job ruft das Modell also nicht noch einmal.
 */
const AusloesenAus = z.object({ lauf: z.uuid(), kategorie: z.string().nullable(), verfahren: z.enum(["regel", "modell", "fehler"]) }).passthrough();

/** Setzt die Einstufung und verteilt, wenn es eine Kategorie gibt. Der Auftrag ist in `c` gesperrt, die Sperre `sperre(c)` gehalten. */
export async function einstufungSpeichern(
  ctx: Ctx, c: PoolClient, a: AuftragZeile, e: { kategorie: string | null; lauf: string | null; verfahren: "regel" | "modell" | "fehler" | "hand" },
): Promise<void> {
  let aktuell: AuftragZeile = a;
  if (a.status === "neu") aktuell = { ...a, status: uebergang("eingestuft", "neu") };
  aktuell = { ...aktuell, kategorie: e.kategorie };
  await c.query("UPDATE auftraege SET kategorie = $2, lauf = $3, verfahren = $4, status = $5 WHERE id = $1", [a.id, e.kategorie, e.lauf, e.verfahren, aktuell.status]);
  await ctx.audit.log(c, { aktion: "eingestuft", ziel: a.id, details: { verfahren: e.verfahren } });
  if (aktuell.status === "offen" && e.kategorie !== null) {
    const w = await waehle(ctx, c, aktuell, []);
    if (w) await zuweisen(ctx, c, aktuell, w, "zugewiesen");
  }
}

export async function einstufen(ctx: Ctx, auftragId: string): Promise<void> {
  const a = (await db(ctx).tx(null, (c) => c.query<AuftragZeile>(`SELECT ${AUFTRAG_SPALTEN} FROM auftraege WHERE id = $1`, [auftragId]))).rows[0];
  if (!a || a.status !== "neu") return; // gelöscht oder schon weiter (Job doppelt zugestellt)
  const ausloesen = ctx.ports.automation?.ausloesen;
  if (!ausloesen) throw new Error("Port automation.ausloesen fehlt");
  // Das Modell läuft außerhalb der Transaktion.
  const r = AusloesenAus.parse(await ausloesen({ quelle: "auftraege", ref: a.id, text: auftragsText(a) }));
  await db(ctx).tx(null, async (c) => {
    await sperre(c);
    const jetzt = await auftragSperren(c, a.id);
    if (!jetzt || jetzt.status !== "neu") return;
    await einstufungSpeichern(ctx, c, jetzt, { kategorie: r.kategorie, lauf: r.lauf, verfahren: r.verfahren });
  });
}
