import { z } from "zod";

/**
 * CSV-Leser für die Ortsdatei: `name,country,region,population,lat,lng,is_capital`, Kopfzeile Pflicht.
 * Herkunft: Feldaufteilung nach RFC 4180 (Anführungszeichen, doppelte Anführungszeichen) aus
 * skeletons/s4-community/backend/src/database/seeds/seed-cities.ts, hier mit Zeilennummern und Prüfung je Zeile.
 * Fehlertexte nennen nur das Feld, nie den Zeileninhalt.
 */

export const KOPF = ["name", "country", "region", "population", "lat", "lng", "is_capital"] as const;
export const MAX_FEHLER = 50;

export interface OrtZeile {
  readonly name: string;
  readonly land: string;
  readonly region: string | null;
  readonly einwohner: number | null;
  readonly lat: number;
  readonly lng: number;
  readonly hauptstadt: boolean;
}

export interface CsvErgebnis {
  readonly zeilen: OrtZeile[];
  /** Gültig, aber außerhalb von `laender`, oder doppelt in der Datei. */
  readonly uebersprungen: number;
  /** Höchstens MAX_FEHLER Einträge. */
  readonly fehler: { zeile: number; grund: string }[];
  readonly fehlerGesamt: number;
}

/** Zerlegt Text in Datensätze (Anführungszeichen dürfen Kommas und Zeilenumbrüche enthalten). `zeile` = Startzeile. */
function datensaetze(text: string): { zeile: number; felder: string[] }[] {
  const aus: { zeile: number; felder: string[] }[] = [];
  let felder: string[] = [];
  let feld = "";
  let inAnf = false;
  let zeile = 1;
  let start = 1;
  let leer = true;
  const ende = () => {
    felder.push(feld);
    if (!(felder.length === 1 && felder[0]!.trim() === "" && leer)) aus.push({ zeile: start, felder });
    felder = []; feld = ""; leer = true;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inAnf) {
      if (c === '"' && text[i + 1] === '"') { feld += '"'; i++; }
      else if (c === '"') inAnf = false;
      else { feld += c; if (c === "\n") zeile++; }
      continue;
    }
    if (c === '"') { inAnf = true; leer = false; }
    else if (c === ",") { felder.push(feld); feld = ""; leer = false; }
    else if (c === "\r") { /* CRLF: das \n beendet die Zeile */ }
    else if (c === "\n") { ende(); zeile++; start = zeile; }
    else { feld += c; leer = false; }
  }
  ende();
  return aus;
}

const ZAHL = /^-?\d{1,3}(\.\d+)?$/;
const text = (max: number) => z.string().trim().min(1).max(max);
const Zeile = z.object({
  name: text(200),
  land: text(100),
  region: z.string().trim().max(200).transform((s) => (s === "" ? null : s)),
  einwohner: z.string().trim().refine((s) => s === "" || /^\d{1,9}$/.test(s), "Zahl erwartet").transform((s) => (s === "" ? null : Number(s))),
  lat: z.string().trim().regex(ZAHL).transform(Number).pipe(z.number().min(-90).max(90)),
  lng: z.string().trim().regex(ZAHL).transform(Number).pipe(z.number().min(-180).max(180)),
  hauptstadt: z.string().trim().transform((s) => s.toLowerCase() === "true"),
}).strict();

const FELDNAME: Record<string, string> = { name: "name", land: "country", region: "region", einwohner: "population", lat: "lat", lng: "lng", hauptstadt: "is_capital" };

export function liesCsv(inhalt: string, opt: { laender: readonly string[] | null }): CsvErgebnis {
  const saetze = datensaetze(inhalt.replace(/^﻿/, ""));
  const kopf = saetze[0]?.felder.map((f) => f.trim()) ?? [];
  if (kopf.length !== KOPF.length || KOPF.some((k, i) => kopf[i] !== k)) throw new Error(`Kopfzeile muss ${KOPF.join(",")} lauten`);
  const erlaubt = opt.laender ? new Set(opt.laender) : null;
  const zeilen: OrtZeile[] = [];
  const gesehen = new Set<string>();
  const fehler: { zeile: number; grund: string }[] = [];
  let fehlerGesamt = 0;
  let uebersprungen = 0;
  const melde = (zeile: number, grund: string) => { fehlerGesamt++; if (fehler.length < MAX_FEHLER) fehler.push({ zeile, grund }); };
  for (const s of saetze.slice(1)) {
    if (s.felder.length !== KOPF.length) { melde(s.zeile, `${s.felder.length} statt ${KOPF.length} Felder`); continue; }
    const r = Zeile.safeParse({ name: s.felder[0], land: s.felder[1], region: s.felder[2], einwohner: s.felder[3], lat: s.felder[4], lng: s.felder[5], hauptstadt: s.felder[6] });
    if (!r.success) {
      const felder = [...new Set(r.error.issues.map((i) => FELDNAME[String(i.path[0])] ?? "?"))];
      melde(s.zeile, `Feld ungültig: ${felder.join(", ")}`);
      continue;
    }
    const d = r.data;
    if (erlaubt && !erlaubt.has(d.land)) { uebersprungen++; continue; }
    const lat = Math.round(d.lat * 1e6) / 1e6;
    const lng = Math.round(d.lng * 1e6) / 1e6;
    const schluessel = JSON.stringify([d.land, d.name, lat, lng]);
    if (gesehen.has(schluessel)) { uebersprungen++; continue; }
    gesehen.add(schluessel);
    zeilen.push({ ...d, lat, lng });
  }
  return { zeilen, uebersprungen, fehler, fehlerGesamt };
}
