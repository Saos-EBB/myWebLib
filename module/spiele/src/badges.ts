import { db, istUuid, teil, type Ctx } from "./basis";

/** Badges: aktive eines Nutzers (nicht abgelaufen). Quelle: S4 hidden/badge/badge.service.ts. Vergeben werden sie bei Auflösung und Kneifen (beef.ts). */
export async function aktiveBadges(ctx: Ctx, userId: string) {
  await teil(ctx, "badges");
  if (!istUuid(userId)) return [];
  const r = await db(ctx).tx(null, (c) => c.query<{ id: string; beef_id: string; art: string; laeuft_ab: Date; erstellt: Date }>(
    "SELECT id, beef_id, art, laeuft_ab, erstellt FROM badges WHERE user_id = $1 AND laeuft_ab > now() ORDER BY erstellt DESC, id", [userId]));
  return r.rows.map((b) => ({ id: b.id, beefId: b.beef_id, art: b.art, laeuftAb: b.laeuft_ab, erstellt: b.erstellt }));
}
