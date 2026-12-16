import type { PoolClient } from "pg";
import { z } from "zod";
import { HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { AuftraegeConfig, Regel } from "./config";

/**
 * Zuweisen nach Regeln, ohne KI und ohne Leistungsdaten (docs/kernel/module/auftraege.md).
 * Herkunft: neu. Die Übergangstabelle folgt dem Muster `zustandsautomat-als-uebergangstabelle` aus Reusable (nur die Idee).
 * Eine Verteilung zugleich (Advisory-Lock): sonst bekämen zwei Aufträge dieselbe „reihum“-Person.
 */
export type Ctx = ModulKontext<AuftraegeConfig>;
export type Status = "neu" | "offen" | "zugewiesen" | "abgeschlossen";

export function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "auftraege läuft ohne DB");
  return ctx.db;
}

/** Erlaubte Übergänge. Alles andere ist ein Konflikt (409). */
const UEBERGAENGE = {
  eingestuft: { von: ["neu"], nach: "offen" },
  zugewiesen: { von: ["offen"], nach: "zugewiesen" },
  weitergegeben: { von: ["zugewiesen"], nach: "zugewiesen" },
  zurueckgegeben: { von: ["zugewiesen"], nach: "offen" },
  abgeschlossen: { von: ["zugewiesen"], nach: "abgeschlossen" },
} as const satisfies Record<string, { von: readonly Status[]; nach: Status }>;
export type Uebergang = keyof typeof UEBERGAENGE;

/** Neuer Status oder 409. */
export function uebergang(name: Uebergang, von: Status): Status {
  const u = UEBERGAENGE[name];
  if (!(u.von as readonly Status[]).includes(von)) throw new HttpFehler("konflikt", "Dieser Schritt ist für den Auftrag nicht möglich");
  return u.nach;
}

export interface AuftragZeile {
  id: string; titel: string; beschreibung: string; von: Date | null; bis: Date | null; kategorie: string | null;
  lauf: string | null; verfahren: string | null; status: Status;
}
export const AUFTRAG_SPALTEN = "id, titel, beschreibung, von, bis, kategorie, lauf, verfahren, status";

/** Text, den automation einstuft (und den eine Korrektur wieder braucht): muss an beiden Stellen derselbe sein. */
export const auftragsText = (a: Pick<AuftragZeile, "titel" | "beschreibung">) => `${a.titel}\n\n${a.beschreibung}`;

/** Eine Verteilung zugleich; in jeder tx, die zuweist, zuerst aufrufen. */
export async function sperre(c: PoolClient): Promise<void> {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('auftraege.verteilen'))");
}

export async function auftragSperren(c: PoolClient, id: string): Promise<AuftragZeile | undefined> {
  return (await c.query<AuftragZeile>(`SELECT ${AUFTRAG_SPALTEN} FROM auftraege WHERE id = $1 FOR UPDATE`, [id])).rows[0];
}

const VerfuegbarAus = z.object({ verfuegbar: z.boolean() }).strict();

export interface Wahl { readonly person: string; readonly regel: Regel | "manuell"; readonly grund: string }

/**
 * Wählt eine Person für den Auftrag oder null (niemand erfüllt alle Regeln). Schreibt nichts.
 * Kandidaten: aktive Personen ohne `ausschliessen`. Jede Regel aus der Reihenfolge verkleinert die Menge; wird sie leer, gibt es niemanden.
 */
export async function waehle(ctx: Ctx, c: PoolClient, a: AuftragZeile, ausschliessen: readonly string[]): Promise<Wahl | null> {
  const cfg = await ctx.einstellungen.lesen();
  let kand = (await c.query<{ person_id: string }>(
    "SELECT person_id FROM personen WHERE aktiv AND NOT (person_id = ANY($1::uuid[])) ORDER BY person_id", [ausschliessen])).rows.map((r) => r.person_id);
  if (kand.length === 0) return null;
  const teile: string[] = [];
  let regel: Regel = "reihum";
  const schritt = (r: Regel, text: string, vorher: number) => {
    teile.push(`${text}: ${kand.length} von ${vorher}`);
    if (kand.length < vorher) regel = r;
  };
  for (const r of cfg.reihenfolge) {
    const vorher = kand.length;
    if (r === "qualifikation") {
      const noetig = (a.kategorie && cfg.anforderungen[a.kategorie]) || [];
      if (noetig.length === 0) continue; // keine Anforderung: Schritt ohne Wirkung
      kand = (await c.query<{ person_id: string }>(
        `SELECT person_id FROM qualifikationen WHERE person_id = ANY($1::uuid[]) AND qualifikation = ANY($2::text[])
          GROUP BY person_id HAVING count(*) = $3 ORDER BY person_id`, [kand, noetig, new Set(noetig).size])).rows.map((x) => x.person_id);
      schritt(r, `Qualifikation ${[...new Set(noetig)].join(" + ")}`, vorher);
    } else if (r === "verfuegbar") {
      const frei = ctx.ports.kalender?.verfuegbar;
      if (!frei || !a.von || !a.bis) { teile.push("verfügbar: nicht geprüft"); continue; }
      const ok: string[] = [];
      for (const p of kand) {
        const aus = VerfuegbarAus.parse(await frei({ person: p, von: a.von.toISOString(), bis: a.bis.toISOString() }));
        if (aus.verfuegbar) ok.push(p);
      }
      kand = ok;
      schritt(r, "verfügbar im Zeitraum des Auftrags", vorher);
    } else if (r === "wenigste_offene") {
      // Jetziger Stand, nicht gespeichert: aktive Zuweisungen auf Aufträgen, die noch laufen.
      const n = new Map((await c.query<{ person_id: string; n: number }>(
        `SELECT z.person_id, count(*)::int AS n FROM zuweisungen z JOIN auftraege t ON t.id = z.auftrag_id
          WHERE z.aktiv AND t.status = 'zugewiesen' AND z.person_id = ANY($1::uuid[]) GROUP BY z.person_id`, [kand])).rows.map((x) => [x.person_id, x.n]));
      const min = Math.min(...kand.map((p) => n.get(p) ?? 0));
      kand = kand.filter((p) => (n.get(p) ?? 0) === min);
      schritt(r, `wenigste offene (${min})`, vorher);
    } else {
      // Wessen letzte Zuweisung am längsten her ist (nie = zuerst), Gleichstand nach person_id.
      const letzte = (await c.query<{ person_id: string }>(
        `SELECT p AS person_id FROM unnest($1::uuid[]) AS p
          ORDER BY (SELECT max(erstellt) FROM zuweisungen WHERE person_id = p) ASC NULLS FIRST, p LIMIT 1`, [kand])).rows[0]!.person_id;
      kand = [letzte];
      schritt(r, "reihum (am längsten her)", vorher);
    }
    if (kand.length === 0) return null;
  }
  return { person: kand[0]!, regel, grund: teile.join(" · ") || "einzige Person im Team" };
}

/** Schreibt die Zuweisung samt Status, Audit und Event. Der Auftrag ist in `c` gesperrt (Status `von`). */
export async function zuweisen(ctx: Ctx, c: PoolClient, a: AuftragZeile, w: Wahl, art: "zugewiesen" | "weitergegeben"): Promise<void> {
  const nach = uebergang(art, a.status);
  await c.query("INSERT INTO zuweisungen (auftrag_id, person_id, regel, grund) VALUES ($1, $2, $3, $4)", [a.id, w.person, w.regel, w.grund]);
  await c.query("UPDATE auftraege SET status = $2 WHERE id = $1", [a.id, nach]);
  await ctx.audit.log(c, { aktion: "zugewiesen", ziel: a.id, details: { regel: w.regel } });
  await ctx.events.senden(c, "auftraege.zugewiesen", { auftrag: a.id, person: w.person, regel: w.regel });
}

/**
 * Verteilt einen `offen`en Auftrag (eigene tx mit Sperre). Liefert true, wenn jetzt jemand zuständig ist.
 * Läuft auch aus Jobs und Hörern, darum prüft sie den Stand in der tx neu.
 */
export async function verteileOffenen(ctx: Ctx, auftragId: string): Promise<boolean> {
  return db(ctx).tx(null, async (c) => {
    await sperre(c);
    const a = await auftragSperren(c, auftragId);
    if (!a || a.status !== "offen" || a.kategorie === null) return false;
    const w = await waehle(ctx, c, a, []);
    if (!w) return false;
    await zuweisen(ctx, c, a, w, "zugewiesen");
    return true;
  });
}
