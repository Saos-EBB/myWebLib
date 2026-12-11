/**
 * Beträge als ganze Cent. Dezimal-Strings (XML: "1234.50") werden per String-Zerlegung umgerechnet,
 * nie über Fließkomma (0.1 + 0.2 und Rundung bei * 100 sind der Grund).
 */

const DEZIMAL = /^([+-]?)(\d{1,12})(?:\.(\d+))?$/;
const MAX_CENT = 2_147_483_647;

/** "100.00" → 10000, "5" → 500, "5.1" → 510. Mehr als zwei Nachkommastellen nur, wenn der Rest Nullen sind. Sonst null. */
export function dezimalZuCent(roh: string): number | null {
  const m = DEZIMAL.exec(roh.trim());
  if (!m) return null;
  const [, vz, ganz, nach = ""] = m;
  if (/[^0]/.test(nach.slice(2))) return null;
  const cent = Number(ganz) * 100 + Number(nach.slice(0, 2).padEnd(2, "0"));
  if (!Number.isSafeInteger(cent) || cent > MAX_CENT) return null;
  return vz === "-" ? -cent : cent;
}

/** 12050 → "120,50" (nur Anzeige im CSV, ebenfalls ohne Fließkomma). */
export function centZuText(cent: number): string {
  const neg = cent < 0;
  const a = Math.abs(cent);
  const text = `${Math.trunc(a / 100)},${String(a % 100).padStart(2, "0")}`;
  return neg ? `-${text}` : text;
}
