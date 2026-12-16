/** Formate der Mitglieder-UI. Beträge sind ganze Cent, gerechnet wird nur mit Ganzzahlen. */

/** 6000 → `60,00 €`, `-150` → `-1,50 €`, Tausenderpunkt. */
export function euro(cent: number): string {
  const neg = cent < 0;
  const a = Math.abs(Math.trunc(cent));
  const ganz = String(Math.trunc(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${ganz},${String(a % 100).padStart(2, "0")} €`;
}

/** Eingabe `60`, `60,5`, `60,50`, `60.50` → Cent; alles andere (auch mehr als 2 Nachkommastellen, negativ) → null. */
export function parseEuro(text: string): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

/** `2031-03-05` → `05.03.2031`; anderes bleibt unverändert. */
export function datum(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso ?? "";
}

/** Nur die letzten 4 Stellen einer IBAN, der Rest wird verdeckt. */
export function ibanKurz(iban: string): string {
  const s = iban.replace(/\s+/g, "");
  return s.length <= 4 ? s : `${"•".repeat(Math.min(s.length - 4, 16))}${s.slice(-4)}`;
}
