import { randomUUID } from "node:crypto";
import { einzeilig } from "./freigabe";
import { bereinige, db, MAX_TEXT, type Ctx } from "./kontext";
import type { OffenesPostfach, Postfach } from "./postfach";

/**
 * Abholen: neue Mails lesen (nur lesend, siehe postfach.ts), je Mail eine Transaktion mit Zeile, Event und neuem Stand.
 * Doppelte (gleiche UID oder Message-ID, z. B. nach UIDVALIDITY-Wechsel) legt die DB nicht noch einmal an.
 * Ins Log geht nie Absender, Betreff oder Text.
 */
export async function abholen(ctx: Ctx, postfach: Postfach): Promise<{ neu: number }> {
  const d = db(ctx);
  let offen: OffenesPostfach | undefined;
  let neu = 0;
  try {
    const o = await postfach.oeffne();
    offen = o;
    const stand = (await d.tx(null, (c) => c.query<{ uid_validity: string | null; letzte_uid: string }>("SELECT uid_validity, letzte_uid FROM postfach_stand WHERE id = 1"))).rows[0]!;
    let letzte = Number(stand.letzte_uid);
    if (stand.uid_validity !== o.uidValidity) {
      // Neue UID-Zählung im Postfach: von vorn lesen. Schon bekannte Mails fängt UNIQUE (message_id) ab.
      letzte = 0;
      await d.tx(null, (c) => c.query("UPDATE postfach_stand SET uid_validity = $1, letzte_uid = 0, geaendert = now() WHERE id = 1", [o.uidValidity]));
    }
    for await (const m of o.neue(letzte, ctx.config.proLauf)) {
      const id = randomUUID();
      const absender = bereinige((m.antwortAn || m.von || "").trim(), 320) || "unbekannt";
      await d.tx(null, async (c) => {
        const r = await c.query(
          `INSERT INTO received_mails (id, uid_validity, uid, message_id, absender, betreff, text, eingegangen, auto_antwort, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
          [id, o.uidValidity, m.uid, m.messageId ? bereinige(m.messageId, 998) : null, absender, einzeilig(bereinige(m.betreff, 1000)),
            m.text === null ? null : bereinige(m.text, MAX_TEXT), m.datum, m.autoAntwort, m.text === null || m.text.trim() === "" ? "ohne_text" : "neu"]);
        if (r.rowCount) {
          await ctx.events.senden(c, "mail-eingang.eingegangen", { id });
          neu++;
        }
        await c.query("UPDATE postfach_stand SET letzte_uid = GREATEST(letzte_uid, $1), geaendert = now() WHERE id = 1", [m.uid]);
      });
    }
  } catch (e) {
    // Meldung ohne Inhalt: Fehlertexte aus dem Postfach könnten Adressen oder Betreffs enthalten.
    ctx.log("error", "Abholen fehlgeschlagen", { art: (e as Error).name });
    throw new Error("Abholen fehlgeschlagen");
  } finally {
    await offen?.schliesse().catch(() => {});
  }
  ctx.log("info", "Postfach abgeholt", { neu });
  return { neu };
}
