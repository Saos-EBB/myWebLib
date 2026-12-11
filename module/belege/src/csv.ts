import { centZuText } from "./geld";

/** Spalten, die die Config wählen darf. `netto`/`ust`/`brutto` = Betrag als Text mit Komma, `*_cent` = ganze Cent. */
export const CSV_SPALTEN = ["datum", "lieferant", "rechnungsnummer", "uid", "waehrung", "netto", "ust", "brutto", "netto_cent", "ust_cent", "brutto_cent", "status"] as const;
export type CsvSpalte = (typeof CSV_SPALTEN)[number];

/** PLATZHALTER: das Format klärt Saos mit dem Steuerberater (siehe docs/kernel/module/belege.md, „Offen“). */
export const CSV_STANDARD: readonly CsvSpalte[] = ["datum", "lieferant", "rechnungsnummer", "netto", "ust", "brutto"];

export interface CsvZeile {
  readonly datum: string | null; readonly lieferant: string | null; readonly rechnungsnummer: string | null;
  readonly uid: string | null; readonly waehrung: string | null; readonly status: string;
  readonly netto_cent: number | null; readonly ust_cent: number | null; readonly brutto_cent: number | null;
}

const BETRAG: Record<string, keyof CsvZeile> = { netto: "netto_cent", ust: "ust_cent", brutto: "brutto_cent" };

/** Text, der mit = + - @ (oder Tab/CR) beginnt, würde in Tabellenprogrammen als Formel laufen: Apostroph davor. */
export function entschaerfe(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

const zelle = (text: string) => `"${text.replaceAll('"', '""').replace(/[\r\n]+/g, " ")}"`;

function wert(z: CsvZeile, s: CsvSpalte): string {
  const b = BETRAG[s];
  if (b) { const c = z[b] as number | null; return c === null ? "" : centZuText(c); }
  const w = z[s as keyof CsvZeile];
  if (w === null) return "";
  // Zahlen (Cent) sind unkritisch, Texte aus Dokumenten nicht.
  return typeof w === "number" ? String(w) : entschaerfe(w);
}

export function baueCsv(zeilen: readonly CsvZeile[], spalten: readonly CsvSpalte[], trenner: string): string {
  const kopf = spalten.map(zelle).join(trenner);
  const rumpf = zeilen.map((z) => spalten.map((s) => zelle(wert(z, s))).join(trenner));
  return [kopf, ...rumpf].join("\r\n") + "\r\n";
}
