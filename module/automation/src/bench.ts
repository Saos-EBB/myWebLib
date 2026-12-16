import { db, llmPort, mitKontext, type Ctx } from "./lauf";

/**
 * Nacht-Bench: der offene Kandidat gegen die aktive Version, nur auf dem Prüfset. Strikt besser → aktiv, sonst abgelehnt.
 * Ohne Kandidat oder ohne Prüfset passiert nichts. Fällt das Modell mitten im Lauf aus, wirft der Job und es wird nichts entschieden.
 */
export async function bench(ctx: Ctx): Promise<void> {
  const kandidat = (await db(ctx).tx(null, (c) => c.query<{ id: string; kontext: string }>(
    "SELECT id, kontext FROM prompt_versionen WHERE status = 'kandidat' ORDER BY erstellt LIMIT 1"))).rows[0];
  if (!kandidat) return;
  const namen = ctx.config.kategorien.map((k) => k.name);
  const pruefset = (await db(ctx).tx(null, (c) => c.query<{ text: string; kategorie: string }>(
    "SELECT text, kategorie FROM labels WHERE satz = 'pruefung' AND kategorie = ANY($1::text[]) ORDER BY erstellt, id", [namen]))).rows;
  if (pruefset.length === 0) return;
  const aktiv = (await db(ctx).tx(null, (c) => c.query<{ id: string; kontext: string }>(
    "SELECT id, kontext FROM prompt_versionen WHERE status = 'aktiv'"))).rows[0];

  const einstufen = llmPort(ctx, "einstufen");
  const treffer = async (kontext: string | undefined) => {
    let n = 0;
    for (const p of pruefset) if ((await einstufen({ text: mitKontext(kontext, p.text), labels: namen })).label === p.kategorie) n++;
    return n;
  };
  // Ohne aktive Version gilt die Grundlinie: nur der Text, ohne Anweisung.
  const alt = await treffer(aktiv?.kontext);
  const neu = await treffer(kandidat.kontext);
  const besser = neu > alt;

  await db(ctx).tx(null, async (c) => {
    const offen = await c.query("SELECT 1 FROM prompt_versionen WHERE id = $1 AND status = 'kandidat' FOR UPDATE", [kandidat.id]);
    if (!offen.rowCount) return;
    // Erst die alte Version ablösen, sonst verletzt der Kandidat kurz den Index „höchstens eine aktiv“.
    if (aktiv) {
      await c.query("UPDATE prompt_versionen SET status = CASE WHEN $4 THEN 'abgeloest' ELSE status END, treffer = $2, geprueft = $3, geprueft_am = now() WHERE id = $1",
        [aktiv.id, alt, pruefset.length, besser]);
    }
    await c.query("UPDATE prompt_versionen SET status = $2, treffer = $3, geprueft = $4, geprueft_am = now() WHERE id = $1",
      [kandidat.id, besser ? "aktiv" : "abgelehnt", neu, pruefset.length]);
    await ctx.audit.log(c, { aktion: besser ? "prompt_aktiviert" : "prompt_abgelehnt", ziel: kandidat.id, details: { kandidat: neu, aktiv: alt, geprueft: pruefset.length } });
  });
}
