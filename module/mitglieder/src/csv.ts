/**
 * CSV für den Zahlungsabgleich (A4): eigener kleiner Parser (RFC-4180-Stil: Anführungszeichen, "" als Anführungszeichen,
 * Trennzeichen und Zeilenumbrüche in Anführungszeichen), dazu Betrag in Cent und Datum aus Zeichenketten. Nie Float.
 */

export interface CsvZeile { readonly zeile: number; readonly felder: readonly string[] }

/** Zerlegt `text`; `zeile` ist die Zeile, in der der Datensatz beginnt (1 = erste Zeile). Leere Zeilen entfallen. */
export function parseCsv(text: string, trenner: string): CsvZeile[] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const aus: CsvZeile[] = [];
  let felder: string[] = [];
  let feld = "";
  let imText = false;
  let zeile = 1;
  let start = 1;
  let gefuellt = false;
  const schliesse = () => {
    felder.push(feld);
    if (felder.length > 1 || felder[0]!.trim() !== "" || gefuellt) aus.push({ zeile: start, felder });
    felder = []; feld = ""; gefuellt = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (imText) {
      if (c === '"') {
        if (text[i + 1] === '"') { feld += '"'; i++; } else imText = false;
      } else { if (c === "\n") zeile++; feld += c; }
    } else if (c === '"' && feld === "") { imText = true; gefuellt = true; }
    else if (c === trenner) felder.push(feld), feld = "";
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      schliesse(); zeile++; start = zeile;
    } else feld += c;
  }
  if (imText) throw new Error("Anführungszeichen nicht geschlossen");
  if (feld !== "" || felder.length > 0 || gefuellt) schliesse();
  return aus;
}

/** "60,50" → 6050. Dezimalzeichen aus der Config, das jeweils andere Zeichen (. oder ,) darf nur als Tausendertrenner stehen. Null bei ungültig. */
export function parseCent(roh: string, dezimal: "," | "."): number | null {
  const t = roh.trim().replace(/[\s ]/g, "");
  const tausend = dezimal === "," ? "." : ",";
  const re = new RegExp(`^([+-]?)(\\d{1,3}(?:\\${tausend}\\d{3})+|\\d+)(?:\\${dezimal}(\\d{1,2}))?$`);
  const m = re.exec(t);
  if (!m) return null;
  const ganz = m[2]!.split(tausend).join("");
  // Höchstens 7 Stellen (9.999.999,99): bleibt unter integer (2^31) in zahlung.betrag_cent, sonst 500 statt Fehlerzeile.
  if (ganz.length > 7) return null;
  const cent = Number(ganz) * 100 + Number((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] === "-" ? -cent : cent;
}

/** "05.03.2031" (TT.MM.JJJJ) oder "2031-03-05" (JJJJ-MM-TT) → "2031-03-05". Null bei ungültig (auch 31.02.). */
export function parseDatum(roh: string, format: "TT.MM.JJJJ" | "JJJJ-MM-TT"): string | null {
  const m = (format === "TT.MM.JJJJ" ? /^(\d{2})\.(\d{2})\.(\d{4})$/ : /^(\d{4})-(\d{2})-(\d{2})$/).exec(roh.trim());
  if (!m) return null;
  const [t, mo, j] = format === "TT.MM.JJJJ" ? [m[1]!, m[2]!, m[3]!] : [m[3]!, m[2]!, m[1]!];
  const d = new Date(Date.UTC(Number(j), Number(mo) - 1, Number(t)));
  if (Number(j) < 1900 || d.getUTCFullYear() !== Number(j) || d.getUTCMonth() !== Number(mo) - 1 || d.getUTCDate() !== Number(t)) return null;
  return `${j}-${mo}-${t}`;
}
