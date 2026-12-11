import { RRule } from "rrule";

/**
 * Öffnungszeiten aus RRULE-Text (rrule, BSD-3-Clause) → echte Zeitpunkte. Format:
 *   DTSTART;TZID=Europe/Vienna:20270301T090000
 *   RRULE:FREQ=DAILY;BYDAY=MO,TU
 *   DURATION:PT4H
 * Die Regel läuft auf der Wanduhr (Uhrzeit bleibt über die Zeitumstellung gleich): rrule rechnet dafür mit „schwebenden“
 * UTC-Daten (die Felder sind die Wanduhr, ein UNTIL ist ebenfalls Wanduhr mit Z). Erst danach wandelt `wandZuInstant`
 * Beginn und Ende mit der Zeitzone in echte Zeitpunkte. So ist 01:00–05:00 am Umstellungstag 3 bzw. 5 echte Stunden lang.
 */
export interface Oeffnung {
  readonly tz: string;
  readonly regel: RRule;
  /** Dauer auf der Wanduhr in ms. */
  readonly dauerMs: number;
}

export interface Intervall { readonly von: Date; readonly bis: Date }

const DTSTART = /^DTSTART;TZID=([A-Za-z0-9_+\-/]+):(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/;
const DAUER = /^DURATION:P(?:(\d{1,3})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,4})M)?)?$/;

export function zeitzoneGueltig(tz: string): boolean {
  try { new Intl.DateTimeFormat("de", { timeZone: tz }); return true; } catch { return false; }
}

export function parseOeffnung(text: string): Oeffnung {
  const zeilen = text.split(/\r?\n/).map((z) => z.trim()).filter(Boolean);
  const start = zeilen.map((z) => DTSTART.exec(z)).find(Boolean);
  const regelZeile = zeilen.find((z) => z.startsWith("RRULE:"));
  const dauer = zeilen.map((z) => DAUER.exec(z)).find(Boolean);
  if (!start) throw new Error("DTSTART;TZID=<Zone>:JJJJMMTTThhmmss fehlt oder ist kaputt");
  if (!regelZeile) throw new Error("RRULE fehlt");
  if (!dauer) throw new Error("DURATION (z. B. PT4H) fehlt oder ist kaputt");
  if (zeilen.length !== 3) throw new Error("erlaubt sind genau DTSTART, RRULE und DURATION");
  const tz = start[1]!;
  if (!zeitzoneGueltig(tz)) throw new Error(`unbekannte Zeitzone ${tz}`);
  const dauerMs = ((Number(dauer[1] ?? 0) * 24 + Number(dauer[2] ?? 0)) * 60 + Number(dauer[3] ?? 0)) * 60_000;
  if (dauerMs <= 0) throw new Error("DURATION muss positiv sein");
  const wand = `${start[2]}${start[3]}${start[4]}T${start[5]}${start[6]}${start[7]}Z`;
  const regel = RRule.fromString(`DTSTART:${wand}\n${regelZeile}`);
  return { tz, regel, dauerMs };
}

/** Unterschied Wanduhr − UTC in ms zu einem Zeitpunkt. */
function versatz(t: number, tz: string): number {
  const teile = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t));
  const n = (typ: string) => Number(teile.find((p) => p.type === typ)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(t / 1000) * 1000;
}

/** Wanduhr (als UTC-Felder) → echter Zeitpunkt. Ein Wert in der doppelten Stunde der Umstellung gilt als die spätere (Winterzeit). */
export function wandZuInstant(wand: Date, tz: string): Date {
  const w = wand.getTime();
  const v1 = versatz(w - versatz(w, tz), tz);
  let t = w - v1;
  const v2 = versatz(t, tz);
  if (v2 !== v1) t = w - v2;
  return new Date(t);
}

/** Öffnungsintervalle, die [von, bis) berühren (auch solche, die davor beginnen). */
export function oeffnungen(o: Oeffnung, von: Date, bis: Date): Intervall[] {
  // Wanduhr und UTC liegen höchstens ~1 Tag auseinander, plus Dauer
  const rand = 36 * 3600_000;
  const a = new Date(von.getTime() - o.dauerMs - rand);
  const b = new Date(bis.getTime() + rand);
  const out: Intervall[] = [];
  for (const w of o.regel.between(a, b, true)) {
    const i = { von: wandZuInstant(w, o.tz), bis: wandZuInstant(new Date(w.getTime() + o.dauerMs), o.tz) };
    if (i.bis > von && i.von < bis) out.push(i);
  }
  return out;
}

/** Slots in Schritten von `slotMinuten` ab Beginn jeder Öffnung; nur solche, die ganz in [von, bis] liegen. */
export function slotsAus(liste: readonly Oeffnung[], slotMinuten: number, von: Date, bis: Date): Intervall[] {
  const schritt = slotMinuten * 60_000;
  const nachBeginn = new Map<number, Intervall>();
  for (const o of liste) {
    for (const i of oeffnungen(o, von, bis)) {
      for (let s = i.von.getTime(); s + schritt <= i.bis.getTime(); s += schritt) {
        if (s >= von.getTime() && s + schritt <= bis.getTime()) nachBeginn.set(s, { von: new Date(s), bis: new Date(s + schritt) });
      }
    }
  }
  return [...nachBeginn.values()].sort((x, y) => x.von.getTime() - y.von.getTime());
}
