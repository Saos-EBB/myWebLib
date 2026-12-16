import { HttpFehler } from "@mylib/kernel";
import { db, teil, type Ctx } from "./basis";

/** Zähne und Ketten. Quelle: S4 hidden/teeth/teeth.service.ts. Zähne vergibt die Auflösung eines Beefs (beef.ts). */

export async function zaehne(ctx: Ctx, userId: string) {
  await teil(ctx, "teeth");
  const r = await db(ctx).tx(userId, (c) => c.query<{ id: string; von_user_id: string; beef_id: string; erstellt: Date; name: string | null }>(
    `SELECT z.id, z.von_user_id, z.beef_id, z.erstellt, p.anzeigename AS name FROM zaehne z LEFT JOIN profile p ON p.user_id = z.von_user_id
      WHERE z.besitzer_id = $1 AND NOT z.in_kette ORDER BY z.erstellt, z.id`, [userId]));
  return r.rows.map((z) => ({ id: z.id, vonUserId: z.von_user_id, vonName: z.name, beefId: z.beef_id, erstellt: z.erstellt }));
}

export async function ketten(ctx: Ctx, userId: string) {
  await teil(ctx, "teeth");
  const r = await db(ctx).tx(userId, (c) => c.query<{ id: string; erstellt: Date }>("SELECT id, erstellt FROM ketten WHERE user_id = $1 ORDER BY erstellt, id", [userId]));
  return r.rows;
}

/**
 * `zaehneProKette` freie Zähne → eine Kette. Je Person unter einer Advisory-Sperre: `LIMIT … FOR UPDATE` allein kann
 * nach dem Warten auf eine parallele Umwandlung zu wenige Zeilen liefern. So gelingen zwei parallele Aufrufe mit genug
 * Zähnen beide, und kein Zahn steckt in zwei Ketten.
 */
export async function umwandeln(ctx: Ctx, userId: string): Promise<{ id: string; erstellt: Date }> {
  const c = await teil(ctx, "teeth");
  return db(ctx).tx(userId, async (cl) => {
    await cl.query("SELECT pg_advisory_xact_lock(hashtext('spiele:teeth:' || $1))", [userId]);
    const z = await cl.query<{ id: string }>(
      "SELECT id FROM zaehne WHERE besitzer_id = $1 AND NOT in_kette ORDER BY erstellt, id LIMIT $2 FOR UPDATE", [userId, c.zaehneProKette]);
    if (z.rowCount! < c.zaehneProKette) throw new HttpFehler("ungueltig", `Nicht genug Zähne (es braucht ${c.zaehneProKette})`);
    await cl.query("UPDATE zaehne SET in_kette = true WHERE id = ANY($1::uuid[])", [z.rows.map((x) => x.id)]);
    return (await cl.query<{ id: string; erstellt: Date }>("INSERT INTO ketten (user_id) VALUES ($1) RETURNING id, erstellt", [userId])).rows[0]!;
  });
}
