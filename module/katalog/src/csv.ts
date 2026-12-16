/**
 * CSV für den Produkt-Import. Herkunft: skeletons/s3-shop/backend/src/modules/core/shop/shop-csv.ts (eigener Code),
 * neu geschrieben ohne class-validator: Zeilen prüft das zod-Schema des Moduls (index.ts), hier steht nur das Lesen.
 */

export const CSV_MAX_ZEILEN = 2000;

/**
 * RFC-4180-artig: Anführungszeichen, "" als Escape, Zeilenumbrüche in Feldern, CRLF, BOM.
 * Trenner aus der Kopfzeile: Excel auf Deutsch schreibt ';'. Leerzeilen (auch ";;;") fallen weg.
 * Liefert je Zeile die Nummer in der Datei (Kopfzeile = 1, wie in Excel, Leerzeilen zählen mit).
 */
export function leseCsv(text: string): { zeile: number; felder: string[] }[] {
  const src = text.replace(/^﻿/, "");
  const kopf = src.slice(0, src.search(/\r?\n|$/));
  const trenner = (kopf.match(/;/g)?.length ?? 0) > (kopf.match(/,/g)?.length ?? 0) ? ";" : ",";
  const aus: { zeile: number; felder: string[] }[] = [];
  let felder: string[] = [];
  let feld = "";
  let imText = false;
  let zeile = 1;
  let start = 1;
  const ende = () => { felder.push(feld); aus.push({ zeile: start, felder }); felder = []; feld = ""; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (imText) {
      if (c === '"' && src[i + 1] === '"') { feld += '"'; i++; }
      else if (c === '"') imText = false;
      else { feld += c; if (c === "\n") zeile++; }
    } else if (c === '"' && feld === "") imText = true;
    else if (c === trenner) { felder.push(feld); feld = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      ende();
      zeile++;
      start = zeile;
    } else feld += c;
  }
  if (feld !== "" || felder.length) ende();
  return aus.filter((r) => r.felder.some((f) => f.trim() !== ""));
}

/**
 * "39,90" / "39.90" / "1.234,50 €" → Cent. null, wenn keine eindeutige Zahl:
 * "12,345" ist mehrdeutig (12,35 oder 12.345?) und wird abgelehnt.
 */
export function preisZuCent(roh: string): number | null {
  let s = roh.replace(/[\s€]/g, "");
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (s.includes(",") && !s.includes(".")) return null;
  else s = s.replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cent = Math.round(Number(s) * 100);
  return Number.isSafeInteger(cent) ? cent : null;
}

/** "19", "19,5", "7 %" → Zahl, sonst null. */
export function prozent(roh: string): number | null {
  const s = roh.replace(/[\s%]/g, "").replace(",", ".");
  return /^\d{1,3}(\.\d{1,2})?$/.test(s) ? Number(s) : null;
}

export function wahrheit(roh: string): boolean | undefined {
  const s = roh.trim().toLowerCase();
  if (["1", "true", "ja", "yes", "x"].includes(s)) return true;
  if (["0", "false", "nein", "no"].includes(s)) return false;
  return undefined;
}
