/**
 * Rechenregeln der Bestellung, reine Funktionen ohne DB (Handoff module/bestellung, Abschnitt Rechenregeln).
 * Herkunft: Zuschnitt aus skeletons/s3-shop `shop-discount.ts` (Code normalisieren, Prüfung, Prozent abrunden,
 * nie über Warenwert, nie auf Versand) und der Cent-Verteilung nach größtem Rest (Snippet cent-verteilung-groesster-rest).
 * Alle Beträge sind ganze Cent.
 */

export const MAX_MENGE = 99;
export const MAX_POSITIONEN = 50;

export interface Wunsch { readonly produktId: string; readonly variantenId: string | null; readonly menge: number }

/** Gleiches Produkt + gleiche Variante werden zusammengefasst, Reihenfolge der ersten Nennung bleibt. */
export function fasseZusammen(positionen: readonly Wunsch[]): Wunsch[] {
  const m = new Map<string, Wunsch>();
  for (const p of positionen) {
    const k = `${p.produktId}|${p.variantenId ?? ""}`;
    const alt = m.get(k);
    m.set(k, alt ? { ...alt, menge: alt.menge + p.menge } : { ...p });
  }
  return [...m.values()];
}

export class RechenFehler extends Error {
  override name = "RechenFehler";
  constructor(readonly grund: "menge" | "zu_viele_positionen") { super(grund); }
}

/** Prüft die zusammengefasste Liste: Menge 1–99 je Position, höchstens 50 Positionen. */
export function pruefeWarenkorb(positionen: readonly Wunsch[]): void {
  if (positionen.length > MAX_POSITIONEN) throw new RechenFehler("zu_viele_positionen");
  for (const p of positionen) if (!Number.isInteger(p.menge) || p.menge < 1 || p.menge > MAX_MENGE) throw new RechenFehler("menge");
}

/** Leerzeichen raus, Großbuchstaben. */
export const normalisiereCode = (code: string): string => code.replace(/\s+/g, "").toUpperCase();

export interface Rabattcode {
  readonly prozent: number | null;
  readonly betragCent: number | null;
  readonly mindestwertCent: number;
  readonly maxNutzungen: number | null;
  readonly gueltigBis: Date | null;
  readonly aktiv: boolean;
}
export type RabattFehler = "unbekannt" | "abgelaufen" | "aufgebraucht" | "mindestwert";

/** Unbekannt und inaktiv geben bewusst dieselbe Meldung (kein Abklopfen von Codes). `genutzt` = Bestellungen mit dem Code außer `verfallen`. */
export function pruefeRabatt(code: Rabattcode | null, warenwertCent: number, genutzt: number, jetzt: Date): RabattFehler | null {
  if (!code || !code.aktiv) return "unbekannt";
  if (code.gueltigBis && code.gueltigBis.getTime() <= jetzt.getTime()) return "abgelaufen";
  if (code.maxNutzungen !== null && genutzt >= code.maxNutzungen) return "aufgebraucht";
  if (warenwertCent < code.mindestwertCent) return "mindestwert";
  return null;
}

/** Prozent abgerundet, fester Betrag höchstens Warenwert. Nie auf den Versand. */
export function rabattCent(code: Pick<Rabattcode, "prozent" | "betragCent">, warenwertCent: number): number {
  if (code.prozent !== null) return Number((BigInt(warenwertCent) * BigInt(code.prozent)) / 100n);
  return Math.min(code.betragCent ?? 0, warenwertCent);
}

/**
 * Verteilt `summe` anteilig nach `gewichte` auf ganze Cent, Reste nach größtem Rest (bei Gleichstand der frühere Index).
 * Summe der Anteile = `summe` exakt, kein Anteil über seinem Gewicht, wenn `summe` ≤ Σ Gewichte.
 */
export function verteile(gewichte: readonly number[], summe: number): number[] {
  const G = gewichte.reduce((a, b) => a + BigInt(b), 0n);
  if (G === 0n || summe === 0) return gewichte.map(() => 0);
  const S = BigInt(summe);
  const anteile = gewichte.map((g) => (S * BigInt(g)) / G);
  const reste = gewichte.map((g, i) => ({ i, r: (S * BigInt(g)) % G }));
  let uebrig = Number(S - anteile.reduce((a, b) => a + b, 0n));
  reste.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  const aus = anteile.map(Number);
  for (const { i } of reste) {
    if (uebrig <= 0) break;
    aus[i]! += 1;
    uebrig -= 1;
  }
  return aus;
}

export interface RechnungsPosition { readonly menge: number; readonly einzelpreisCent: number; readonly rabattCent: number; readonly steuersatz: number; readonly bezeichnung: string }
export interface RechnungsZeile { readonly bezeichnung: string; readonly menge: number; readonly einzelBruttoCent: number; readonly steuersatz: number }

/**
 * Rechnungszeilen mit ganzzahligem Einzelpreis. Ist der Rabattanteil nicht durch die Menge teilbar, wird die Position in
 * zwei Zeilen geteilt: `menge − r` zu ⌊x⌋ und `r` zu ⌊x⌋ + 1. Σ (menge × einzel) = Σ (Preis × Menge − Rabatt).
 */
export function rechnungsZeilen(positionen: readonly RechnungsPosition[]): RechnungsZeile[] {
  const aus: RechnungsZeile[] = [];
  for (const p of positionen) {
    const total = p.einzelpreisCent * p.menge - p.rabattCent;
    const q = Math.floor(total / p.menge);
    const r = total - q * p.menge;
    if (r === 0) aus.push({ bezeichnung: p.bezeichnung, menge: p.menge, einzelBruttoCent: q, steuersatz: p.steuersatz });
    else {
      aus.push({ bezeichnung: p.bezeichnung, menge: p.menge - r, einzelBruttoCent: q, steuersatz: p.steuersatz });
      aus.push({ bezeichnung: p.bezeichnung, menge: r, einzelBruttoCent: q + 1, steuersatz: p.steuersatz });
    }
  }
  return aus;
}

export interface Summen { readonly warenwertCent: number; readonly rabattCent: number; readonly versandCent: number; readonly gesamtCent: number }
export function summen(positionen: readonly { readonly preisCent: number; readonly menge: number }[], rabatt: number, versandCent: number): Summen {
  const warenwertCent = positionen.reduce((a, p) => a + p.preisCent * p.menge, 0);
  return { warenwertCent, rabattCent: rabatt, versandCent, gesamtCent: warenwertCent - rabatt + versandCent };
}

// ---- Pfand (U-s2) ----

/** Summe Pfand: Pfand je Stück × Menge. */
export const pfandSumme = (positionen: readonly { readonly pfandCent: number; readonly menge: number }[]): number =>
  positionen.reduce((a, p) => a + p.pfandCent * p.menge, 0);

/** Gesamt = Warenwert − Rabatt + Pfand + Versand. Rabatt nie auf Pfand. `summen` bleibt für Bestellungen ohne Pfand unverändert. */
export function summenMitPfand(positionen: readonly { readonly preisCent: number; readonly pfandCent: number; readonly menge: number }[], rabatt: number, versandCent: number): Summen & { readonly pfandCent: number } {
  const s = summen(positionen, rabatt, versandCent);
  const pfandCent = pfandSumme(positionen);
  return { ...s, pfandCent, gesamtCent: s.gesamtCent + pfandCent };
}

/** Eine Rechnungszeile je Position mit Pfand: „Pfand: <Titel>“, Menge, Pfand je Stück, Satz des Pfands. */
export function pfandZeilen(positionen: readonly { readonly bezeichnung: string; readonly menge: number; readonly pfandCent: number }[], steuersatz: number): RechnungsZeile[] {
  return positionen.filter((p) => p.pfandCent > 0).map((p) => ({ bezeichnung: `Pfand: ${p.bezeichnung}`.slice(0, 300), menge: p.menge, einzelBruttoCent: p.pfandCent, steuersatz }));
}
