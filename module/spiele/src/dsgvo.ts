import { db, sperre, type BeefZeile, type Ctx } from "./basis";
import { planeErstattung, verarbeiteAuszahlungen } from "./geld";

/**
 * DSGVO: Auskunft (Art. 15) und Löschen (Art. 17). Löschen ist idempotent (Kernel und pg-boss wiederholen).
 * Beefs der Person verschwinden samt Badges, Zähnen, Wetten und Kommentaren daran (CASCADE, wie in der Quelle).
 * Laufende Beefs: was die Gegenseite und Wetter gezahlt haben, geht zurück. Buchungen in `guthaben` bleiben (gesetzlich).
 */

export async function personExport(ctx: Ctx, personId: string) {
  return db(ctx).tx(personId, async (c) => {
    const q = async (sql: string) => (await c.query(sql, [personId])).rows;
    return {
      badges: await q("SELECT beef_id, art, laeuft_ab, erstellt FROM badges WHERE user_id = $1 ORDER BY erstellt, id"),
      zaehne: await q("SELECT beef_id, von_user_id, besitzer_id, in_kette, erstellt FROM zaehne WHERE besitzer_id = $1 OR von_user_id = $1 ORDER BY erstellt, id"),
      ketten: await q("SELECT id, erstellt FROM ketten WHERE user_id = $1 ORDER BY erstellt, id"),
      beefs: await q("SELECT id, initiator_id, ziel_id, tldr, status, sieger_id, spielart, einsatz, pot, endet, erstellt FROM beefs WHERE initiator_id = $1 OR ziel_id = $1 ORDER BY erstellt, id"),
      stimmen: await q("SELECT beef_id, seite, einsatz, gebucht, erstellt FROM beef_stimmen WHERE waehler_id = $1 ORDER BY erstellt"),
      kommentare: await q("SELECT beef_id, inhalt, erstellt FROM beef_kommentare WHERE user_id = $1 ORDER BY erstellt, id"),
      exil: await q("SELECT bis FROM exil WHERE user_id = $1"),
      auszahlungen: await q("SELECT referenz, betrag, grund, erledigt, erstellt FROM auszahlungen WHERE user_id = $1 ORDER BY erstellt, referenz"),
    };
  });
}

export async function personLoeschen(ctx: Ctx, personId: string): Promise<void> {
  const beefIds = await db(ctx).tx(null, async (c) => {
    const ids = (await c.query<{ id: string }>("SELECT id FROM beefs WHERE initiator_id = $1 OR ziel_id = $1 ORDER BY id", [personId])).rows.map((r) => r.id);
    for (const id of ids) {
      const b: BeefZeile | null = await sperre(c, id);
      if (!b) continue;
      // Geld der anderen zurück, solange der Beef es hält; die eigenen Einsätze der Person bleiben (Konto wird gelöscht).
      if (["freigabe", "wartet", "aktiv", "spiel_bereit", "im_spiel"].includes(b.status)) await planeErstattung(c, b, personId);
      await c.query("DELETE FROM beefs WHERE id = $1", [id]);
    }
    await c.query("DELETE FROM beef_stimmen WHERE waehler_id = $1", [personId]);
    await c.query("DELETE FROM beef_kommentare WHERE user_id = $1", [personId]);
    await c.query("DELETE FROM badges WHERE user_id = $1", [personId]);
    await c.query("DELETE FROM zaehne WHERE besitzer_id = $1 OR von_user_id = $1", [personId]);
    await c.query("DELETE FROM ketten WHERE user_id = $1", [personId]);
    await c.query("DELETE FROM exil WHERE user_id = $1", [personId]);
    await c.query("DELETE FROM profile WHERE user_id = $1", [personId]);
    // Offene Gutschriften an die Person selbst entfallen mit dem Konto; die Erstattungen an andere (oben geplant) bleiben.
    await c.query("DELETE FROM auszahlungen WHERE user_id = $1", [personId]);
    return ids;
  });
  for (const id of beefIds) await verarbeiteAuszahlungen(ctx, id);
}
