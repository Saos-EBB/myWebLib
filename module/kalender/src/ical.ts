/**
 * iCalendar (RFC 5545) ohne Paket: nur VEVENT mit Zeiten in UTC. UTC-Zeiten sind eindeutig, also braucht es kein
 * VTIMEZONE, und der Sommerzeitwechsel macht die Kalender-App des Empfängers.
 */
export interface IcalTermin {
  readonly id: string;
  readonly titel: string;
  readonly ort: string;
  readonly beschreibung: string;
  readonly beginn: Date;
  readonly ende: Date;
  readonly geaendert: Date;
}

/** 3.3.5 DATE-TIME in UTC: 20261207T051500Z */
export function icalZeit(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** 3.3.11 TEXT: Backslash, Semikolon, Komma, Zeilenumbruch escapen; andere Steuerzeichen weg. */
export function icalText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

/** 3.1 Zeilen höchstens 75 Bytes, Fortsetzung mit CRLF + Leerzeichen. Nie mitten in einem UTF-8-Zeichen trennen. */
export function falte(zeile: string): string {
  const teile: string[] = [];
  let aktuell = "";
  let bytes = 0;
  for (const zeichen of zeile) {
    const n = Buffer.byteLength(zeichen);
    const max = teile.length === 0 ? 75 : 74; // Folgezeilen beginnen mit einem Leerzeichen
    if (bytes + n > max) {
      teile.push(aktuell);
      aktuell = "";
      bytes = 0;
    }
    aktuell += zeichen;
    bytes += n;
  }
  teile.push(aktuell);
  return teile.join("\r\n ");
}

export function icalKalender(name: string, termine: readonly IcalTermin[]): string {
  const z: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//mylib//kalender//DE", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${icalText(name)}`];
  for (const t of termine) {
    z.push(
      "BEGIN:VEVENT",
      `UID:${t.id}@kalender.mylib`,
      `DTSTAMP:${icalZeit(t.geaendert)}`,
      `DTSTART:${icalZeit(t.beginn)}`,
      `DTEND:${icalZeit(t.ende)}`,
      `SUMMARY:${icalText(t.titel)}`,
      ...(t.ort ? [`LOCATION:${icalText(t.ort)}`] : []),
      ...(t.beschreibung ? [`DESCRIPTION:${icalText(t.beschreibung)}`] : []),
      "END:VEVENT",
    );
  }
  z.push("END:VCALENDAR");
  return z.map(falte).join("\r\n") + "\r\n";
}
