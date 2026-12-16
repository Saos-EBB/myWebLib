import type { PoolClient } from "pg";
import { db, type BeefZeile, type Ctx } from "./basis";

/**
 * Geld nur über die Ports von `guthaben`, nie direkt. Abbuchen ist die Absicht zuerst (Zeile mit Flag), dann der Port,
 * dann das Flag; Gutschriften werden erst in `auszahlungen` geplant (in der tx des Beefs) und danach gebucht. Jede
 * Buchung hat eine Referenz mit Präfix `spiele:`, damit Wiederholen (Job, Absturz) nie doppelt bucht.
 */

export type PortErgebnis =
  | { ok: true; buchungId: string; stand: number; neu: boolean }
  | { ok: false; fehler: "nicht_genug" | "referenz_belegt" | "gesperrt" };

function port(ctx: Ctx, name: "abbuchen" | "gutschreiben") {
  const f = ctx.ports.guthaben?.[name];
  if (!f) throw new Error("Port guthaben fehlt");
  return f;
}

export const abbuchen = async (ctx: Ctx, userId: string, betrag: number, referenz: string, grund?: string) =>
  (await port(ctx, "abbuchen")({ userId, betrag, referenz, grund })) as PortErgebnis;

export const gutschreiben = async (ctx: Ctx, userId: string, betrag: number, referenz: string, grund?: string) =>
  (await port(ctx, "gutschreiben")({ userId, betrag, referenz, grund })) as PortErgebnis;

/** Plant eine Gutschrift (idempotent über die Referenz). */
export async function plane(c: PoolClient, a: { referenz: string; userId: string; betrag: number; beefId: string; grund: string }): Promise<void> {
  if (a.betrag <= 0) return;
  await c.query(
    "INSERT INTO auszahlungen (referenz, user_id, betrag, beef_id, grund) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (referenz) DO NOTHING",
    [a.referenz, a.userId, a.betrag, a.beefId, a.grund],
  );
}

/**
 * Erstattet alles, was auf diesem Beef liegt: Einsatz je gezahlter Seite und gebuchte Wetten. `ausser`: Person, die
 * gelöscht wird (ihr Geld bleibt, wie es ist).
 */
export async function planeErstattung(c: PoolClient, b: BeefZeile, ausser?: string): Promise<void> {
  const zahler: [string, string][] = [];
  if (b.initiator_zahlte) zahler.push([b.initiator_id, `spiele:beef:${b.id}:erstattung:${b.initiator_id}`]);
  if (b.ziel_zahlte) zahler.push([b.ziel_id, `spiele:beef:${b.id}:erstattung:${b.ziel_id}`]);
  for (const [userId, referenz] of zahler) {
    if (userId !== ausser) await plane(c, { referenz, userId, betrag: b.einsatz, beefId: b.id, grund: "Erstattung Beef-Einsatz" });
  }
  const st = await c.query<{ waehler_id: string; einsatz: number }>("SELECT waehler_id, einsatz FROM beef_stimmen WHERE beef_id = $1 AND gebucht", [b.id]);
  for (const s of st.rows) {
    if (s.waehler_id !== ausser) await plane(c, { referenz: `spiele:beef:${b.id}:erstattung-stimme:${s.waehler_id}`, userId: s.waehler_id, betrag: s.einsatz, beefId: b.id, grund: "Erstattung Beef-Wette" });
  }
}

/**
 * Bucht geplante Gutschriften über den Port. Gleichzeitige Läufe sind unschädlich (gleiche Referenz = eine Buchung).
 * Eine gesperrte Person (Konto gelöscht) bekommt nichts mehr; der Eintrag gilt als erledigt, mit Vermerk.
 * Fehler im Port lassen den Eintrag offen für den nächsten Lauf. Liefert die Zahl der erledigten.
 */
export async function verarbeiteAuszahlungen(ctx: Ctx, beefId?: string): Promise<number> {
  const offen = await db(ctx).tx(null, (c) => c.query<{ referenz: string; user_id: string; betrag: number; grund: string }>(
    `SELECT referenz, user_id, betrag, grund FROM auszahlungen WHERE erledigt IS NULL ${beefId ? "AND beef_id = $1" : ""} ORDER BY erstellt, referenz LIMIT 200`,
    beefId ? [beefId] : [],
  ));
  let n = 0;
  for (const a of offen.rows) {
    try {
      const r = await gutschreiben(ctx, a.user_id, a.betrag, a.referenz, a.grund);
      await db(ctx).tx(null, (c) => c.query("UPDATE auszahlungen SET erledigt = now(), fehler = $2 WHERE referenz = $1 AND erledigt IS NULL", [a.referenz, r.ok ? null : r.fehler]));
      n++;
    } catch (e) {
      ctx.log("error", "spiele: Auszahlung nicht gebucht, wird wiederholt", { referenz: a.referenz, fehler: e instanceof Error ? e.name : "unbekannt" });
    }
  }
  return n;
}

