import { einstufen } from "./einstufen";
import { db, verteileOffenen, type Ctx } from "./zuweisen";

/** `neu` seit so vielen Minuten: der Job `einstufen` ging verloren (Einreihen gescheitert), der Engpass-Lauf holt ihn nach. */
const NEU_NACHHOLEN_MIN = 15;

/**
 * Täglich: offene Aufträge mit Kategorie erneut verteilen (Leute können frei geworden sein). Wer dann immer noch niemanden hat,
 * ist ein Engpass: Event und Audit mit Zahlen, nie mit Personen oder Texten. „Unterbelegung“ heißt hier: kein Auftrag findet
 * jemanden, der alle Regeln erfüllt; eine Schwelle gibt es nicht (Saos-Wert).
 */
export async function engpass(ctx: Ctx): Promise<void> {
  const verloren = await db(ctx).tx(null, (c) => c.query<{ id: string }>(
    "SELECT id FROM auftraege WHERE status = 'neu' AND erstellt < now() - make_interval(mins => $1) ORDER BY erstellt", [NEU_NACHHOLEN_MIN]));
  for (const a of verloren.rows) await einstufen(ctx, a.id);

  const offene = await db(ctx).tx(null, (c) => c.query<{ id: string }>("SELECT id FROM auftraege WHERE status = 'offen' AND kategorie IS NOT NULL ORDER BY erstellt, id"));
  for (const a of offene.rows) await verteileOffenen(ctx, a.id);

  await db(ctx).tx(null, async (c) => {
    const r = await c.query<{ anzahl: number; kategorien: string[] }>(
      `SELECT count(*)::int AS anzahl, COALESCE(array_agg(DISTINCT kategorie ORDER BY kategorie), '{}') AS kategorien
         FROM auftraege WHERE status = 'offen' AND kategorie IS NOT NULL`);
    const { anzahl, kategorien } = r.rows[0]!;
    if (anzahl === 0) return;
    await ctx.events.senden(c, "auftraege.engpass", { anzahl, kategorien });
    await ctx.audit.log(c, { aktion: "engpass", details: { anzahl } });
  });
}

/** Täglich: nur mit `aufbewahrungTage` werden abgeschlossene, ältere Aufträge samt Zuweisungen gelöscht (CASCADE). */
export async function aufraeumen(ctx: Ctx): Promise<void> {
  const tage = ctx.config.aufbewahrungTage;
  if (tage === null) return;
  await db(ctx).tx(null, async (c) => {
    const r = await c.query("DELETE FROM auftraege WHERE status = 'abgeschlossen' AND erstellt < now() - make_interval(days => $1)", [tage]);
    if (r.rowCount) await ctx.audit.log(c, { aktion: "abgelaufene_geloescht", details: { anzahl: r.rowCount } });
  });
}
