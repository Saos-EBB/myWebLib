import { z } from "zod";

/** Felder eines Belegs. Beträge ganze Cent; `uid` darf fehlen. Grenzen passen zu den Spalten (integer). */
const CENT = z.number().int().min(-2_147_483_648).max(2_147_483_647);
export const BelegFelder = z.object({
  lieferant: z.string().trim().min(1).max(300),
  rechnungsnummer: z.string().trim().min(1).max(100),
  datum: z.iso.date(),
  netto_cent: CENT,
  ust_cent: CENT,
  brutto_cent: CENT,
  waehrung: z.string().regex(/^[A-Z]{3}$/),
  uid: z.string().trim().max(20).nullable(),
});
export type BelegFelder = z.output<typeof BelegFelder>;

/** Eingabe des Menschen (PUT): `uid` darf fehlen. */
export const BelegEingabe = BelegFelder.extend({ uid: z.string().trim().max(20).nullable().optional() }).strict();

const FELDER = ["lieferant", "rechnungsnummer", "datum", "netto_cent", "ust_cent", "brutto_cent", "waehrung"] as const;

const heuteWien = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna" }).format(new Date());

/**
 * UID: Österreich streng (`ATU` + 8 Ziffern, ohne Prüfziffer), andere Länder nur grob (zwei Großbuchstaben + 2 bis 12
 * Zeichen A-Z0-9) und sonst durchgelassen. Leerzeichen sind vorher entfernt.
 */
export function uidGueltig(uid: string): boolean {
  if (uid.startsWith("AT")) return /^ATU\d{8}$/.test(uid);
  return /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(uid);
}

export const normalisiereUid = (uid: string | null | undefined): string | null => {
  const u = (uid ?? "").replace(/\s+/g, "").toUpperCase();
  return u === "" ? null : u;
};

/**
 * Plausi für einen Beleg: liefert die Gründe (kurze Codes, leer = plausibel). Fehlende Felder sind ein Grund.
 * `heute` nur für Tests (YYYY-MM-DD).
 */
export function plausi(b: Partial<Record<keyof BelegFelder, unknown>>, heute: string = heuteWien()): string[] {
  const gruende: string[] = [];
  for (const f of FELDER) if (b[f] === null || b[f] === undefined || b[f] === "") gruende.push(`fehlt_${f}`);
  if (gruende.length) return gruende;
  const r = BelegFelder.safeParse({ ...b, uid: b.uid ?? null });
  if (!r.success) return ["ungueltig_" + String(r.error.issues[0]?.path[0] ?? "feld")];
  const v = r.data;
  if (v.netto_cent + v.ust_cent !== v.brutto_cent) gruende.push("summe_stimmt_nicht");
  if (v.datum > heute) gruende.push("datum_in_zukunft");
  if (v.uid !== null && !uidGueltig(v.uid)) gruende.push("uid_format");
  return gruende;
}
