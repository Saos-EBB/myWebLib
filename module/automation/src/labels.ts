import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { HttpFehler } from "@mylib/kernel";
import { db, MAX_TEXT, sha256, type Ctx } from "./lauf";

/**
 * Feedback-Schleife. Ein Label entsteht nur aus einer menschlichen Korrektur oder Bestätigung, nie aus einem Lauf allein.
 * Die Aufteilung Beispiel/Prüfset hängt nur an der ID des Labels und ist danach fest (Trigger in 001.sql).
 */
export type Satz = "beispiel" | "pruefung";

export function satzFuerId(id: string, pruefJeder: number | null): Satz {
  if (pruefJeder === null) return "beispiel"; // ohne Wert kein Prüfset (Entscheidung Saos 2026-12-16)
  return createHash("sha256").update(id).digest()[0]! % pruefJeder === 0 ? "pruefung" : "beispiel";
}

export const KorrekturEin = z.object({ lauf: z.uuid(), kategorie: z.string().min(1).max(100), text: z.string().min(1).max(MAX_TEXT) }).strict();
export type KorrekturEin = z.output<typeof KorrekturEin>;

/** Menschliche Korrektur (oder Bestätigung): Label anlegen, Lauf als korrigiert markieren. Der Text muss zum Hash des Laufs passen. */
export async function korrigiere(ctx: Ctx, ein: KorrekturEin, nutzerId: string | null): Promise<{ label: string }> {
  if (!ctx.config.kategorien.some((k) => k.name === ein.kategorie)) throw new HttpFehler("ungueltig", "Kategorie gibt es nicht", [{ pfad: "kategorie", nachricht: "unbekannt" }]);
  return db(ctx).tx(nutzerId, async (c) => {
    const l = await c.query<{ text_sha256: string; kategorie: string | null }>("SELECT text_sha256, kategorie FROM laeufe WHERE id = $1 FOR UPDATE", [ein.lauf]);
    if (!l.rows[0]) throw new HttpFehler("nicht_gefunden", "Lauf gibt es nicht");
    if (l.rows[0].text_sha256 !== sha256(ein.text)) throw new HttpFehler("konflikt", "Der Text gehört nicht zu diesem Lauf");
    await c.query("UPDATE laeufe SET korrigiert = true WHERE id = $1", [ein.lauf]);
    const id = randomUUID();
    // Zweite Korrektur desselben Laufs ersetzt die Kategorie; der Satz bleibt (ID des ersten Labels).
    const r = await c.query<{ id: string }>(
      `INSERT INTO labels (id, lauf_id, text, kategorie, satz) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (lauf_id) WHERE lauf_id IS NOT NULL DO UPDATE SET kategorie = EXCLUDED.kategorie RETURNING id`,
      [id, ein.lauf, ein.text, ein.kategorie, satzFuerId(id, ctx.config.pruefJeder)]);
    await ctx.audit.log(c, { aktion: "korrigiert", ziel: ein.lauf, details: { von: l.rows[0].kategorie, nach: ein.kategorie } });
    return { label: r.rows[0]!.id };
  });
}

/** Beispiele für neue Kandidaten-Prompts. Das Prüfset kommt hier nie vor (Abfrage filtert, Test prüft). */
export async function beispiele(ctx: Ctx, limit = 20): Promise<{ id: string; text: string; kategorie: string }[]> {
  return (await db(ctx).tx(null, (c) => c.query<{ id: string; text: string; kategorie: string }>(
    "SELECT id, left(text, 1000) AS text, kategorie FROM labels WHERE satz = 'beispiel' ORDER BY erstellt DESC LIMIT $1", [limit]))).rows;
}
