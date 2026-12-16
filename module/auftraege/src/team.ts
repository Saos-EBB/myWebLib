import { z } from "zod";
import { HttpFehler } from "@mylib/kernel";
import { Qualifikation } from "./config";
import { auftragSperren, db, sperre, verteileOffenen, type Ctx } from "./zuweisen";

/** Team: wer Aufträge bekommen kann. Austritt und DSGVO-Löschung laufen über denselben Weg. */
export const TeamEin = z.object({
  name: z.string().trim().min(1).max(100),
  aktiv: z.boolean(),
  qualifikationen: z.array(Qualifikation).max(20).refine((q) => new Set(q).size === q.length, "Qualifikation doppelt"),
}).strict();
export type TeamEin = z.output<typeof TeamEin>;

/**
 * Entfernt die Person: aktive Aufträge werden `offen` und neu verteilt, alle Zuweisungen der Person und sie selbst werden gelöscht.
 * Idempotent. Liefert false, wenn es die Person nicht gab (und nichts zu löschen war).
 */
export async function personEntfernen(ctx: Ctx, personId: string, akteur: string | null, mitAudit: boolean): Promise<boolean> {
  const betroffen: string[] = [];
  const dagewesen = await db(ctx).tx(akteur, async (c) => {
    await sperre(c);
    const aktive = await c.query<{ auftrag_id: string }>("SELECT auftrag_id FROM zuweisungen WHERE person_id = $1 AND aktiv ORDER BY auftrag_id", [personId]);
    for (const z of aktive.rows) {
      const a = await auftragSperren(c, z.auftrag_id);
      if (a?.status === "zugewiesen") { await c.query("UPDATE auftraege SET status = 'offen' WHERE id = $1", [a.id]); betroffen.push(a.id); }
    }
    const zw = await c.query("DELETE FROM zuweisungen WHERE person_id = $1", [personId]);
    const p = await c.query("DELETE FROM personen WHERE person_id = $1", [personId]);
    const da = (p.rowCount ?? 0) > 0 || (zw.rowCount ?? 0) > 0;
    if (mitAudit && da) await ctx.audit.log(c, { aktion: "person_entfernt", ziel: personId, details: { offen_gemacht: betroffen.length } });
    return da;
  });
  for (const id of betroffen) await verteileOffenen(ctx, id);
  return dagewesen;
}

export async function personSpeichern(ctx: Ctx, personId: string, e: TeamEin, akteur: string | null): Promise<void> {
  await db(ctx).tx(akteur, async (c) => {
    await c.query(
      `INSERT INTO personen (person_id, name, aktiv) VALUES ($1, $2, $3)
       ON CONFLICT (person_id) DO UPDATE SET name = EXCLUDED.name, aktiv = EXCLUDED.aktiv`, [personId, e.name, e.aktiv]);
    await c.query("DELETE FROM qualifikationen WHERE person_id = $1", [personId]);
    if (e.qualifikationen.length) await c.query("INSERT INTO qualifikationen (person_id, qualifikation) SELECT $1, unnest($2::text[])", [personId, e.qualifikationen]);
    await ctx.audit.log(c, { aktion: "team_gespeichert", ziel: personId, details: { aktiv: e.aktiv, qualifikationen: e.qualifikationen.length } });
  });
}

export async function teamLesen(ctx: Ctx, akteur: string | null) {
  const cfg = await ctx.einstellungen.lesen();
  const rows = (await db(ctx).tx(akteur, (c) => c.query<{ person: string; name: string; aktiv: boolean; qualifikationen: string[] }>(
    `SELECT p.person_id AS person, p.name, p.aktiv,
            COALESCE(array_agg(q.qualifikation ORDER BY q.qualifikation) FILTER (WHERE q.qualifikation IS NOT NULL), '{}') AS qualifikationen
       FROM personen p LEFT JOIN qualifikationen q ON q.person_id = p.person_id GROUP BY p.person_id ORDER BY p.name, p.person_id`))).rows;
  return { personen: rows, reihenfolge: cfg.reihenfolge, anforderungen: cfg.anforderungen };
}

export async function exportiere(ctx: Ctx, personId: string) {
  return db(ctx).tx(null, async (c) => ({
    person: (await c.query("SELECT person_id AS \"person\", name, aktiv, erstellt FROM personen WHERE person_id = $1", [personId])).rows[0] ?? null,
    qualifikationen: (await c.query<{ qualifikation: string }>("SELECT qualifikation FROM qualifikationen WHERE person_id = $1 ORDER BY 1", [personId])).rows.map((r) => r.qualifikation),
    zuweisungen: (await c.query(
      `SELECT z.auftrag_id AS auftrag, t.titel, z.regel, z.grund, z.rueckgabe_grund AS "rueckgabeGrund", z.aktiv, z.erstellt
         FROM zuweisungen z JOIN auftraege t ON t.id = z.auftrag_id WHERE z.person_id = $1 ORDER BY z.erstellt`, [personId])).rows,
  }));
}

export const nichtGefunden = () => new HttpFehler("nicht_gefunden", "Nicht gefunden");
