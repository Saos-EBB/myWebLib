import ical from "ical-generator";

/** Eine Termin-Einladung als .ics (ical-generator, MIT). Zeiten in UTC (Z), die Kalender-App zeigt sie in der eigenen Zone. */
export function terminIcs(o: { id: string; titel: string; beginn: Date; ende: Date; beschreibung?: string }): Buffer {
  const kal = ical({ prodId: { company: "mylib", product: "termine", language: "DE" } });
  kal.createEvent({
    id: `${o.id}@termine`,
    start: o.beginn,
    end: o.ende,
    summary: o.titel,
    ...(o.beschreibung ? { description: o.beschreibung } : {}),
  });
  return Buffer.from(kal.toString(), "utf8");
}
