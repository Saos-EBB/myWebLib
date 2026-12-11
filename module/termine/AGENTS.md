# @mylib/modul-termine

Terminbuchung mit Warteliste, Erinnerung und No-Show-Zähler (A3). Handoff: `docs/kernel/module/termine.md`. Status `in-arbeit`, `bedarf` noch nicht gemessen.

- Config (`tenant.module.termine`): `slotMinuten` (Pflicht, kein Standard), `halteMinuten` 60, `erinnerungStunden` 24, `tokenTage` 30, `basisUrl` (für Links in Mails; ohne: relative Pfade im Text), `rate` (60 je 600 s je IP für alle öffentlichen Routen, auch `slots`), `ressourcen: [{ id, name, oeffnung: string[] }]`.
- Öffnungszeiten als Text, genau drei Zeilen: `DTSTART;TZID=Europe/Vienna:20270301T090000`, `RRULE:FREQ=WEEKLY;BYDAY=MO,TU`, `DURATION:PT4H`. rrule rechnet auf der Wanduhr (gleiche Uhrzeit über die Zeitumstellung, ein `UNTIL` ist Wanduhr mit `Z`), `src/oeffnung.ts` macht daraus echte Zeitpunkte. Slots: Raster ab Beginn jeder Öffnung in `slotMinuten`.
- Tabellen: `termin` (`zeitraum tstzrange` UTC, `status`, `gehalten_bis`; `EXCLUDE … WHERE status IN ('bestaetigt','gehalten')`), `warteliste`, `token` (nur SHA-256, `zweck`, `ablauf`, `benutzt_am`), `no_show` (je E-Mail klein geschrieben).
- Routen: `GET /api/termine/slots?ressource&von&bis` (öffentlich, höchstens 62 Tage), `POST /api/termine/buchung` (201 `{ id }`, belegt 409), `POST /warteliste`, `POST /storno`, `POST /angebot`, `POST /bestaetigen` (je `{ token }`, 200; ungültig/abgelaufen/benutzt 410 und Audit `token_missbrauch` mit Grund, nie der Token), `POST /:id/anwesenheit { erschienen }` (Recht `termine.verwalten`; nur aus `bestaetigt`, sonst 409).
- Jobs jede Minute: `halten-ablauf` (gehalten und abgelaufen → `abgelaufen` → nächster Wartelisten-Eintrag), `erinnerung` (einmal je Termin, `erinnert_am` im selben UPDATE, `FOR UPDATE SKIP LOCKED`).
- Mails: `buchung` (mit .ics via ical-generator und Storno-Link), `angebot`, `erinnerung`. Der Token-Klartext steht nie im Modul-Schema und in `kernel.mail_outbox.daten` nur bis zum Versand (`sensibel: true`, danach `{}`).
- Fehler: `konflikt` (409) aus dem Kernel; 410 mit Code `token_ungueltig` im selben Körper-Format.
- DSGVO: `export`/`loeschen` über `nutzer_id` (nur bei angemeldeter Buchung gesetzt; anonyme Buchungen sind nicht zuordenbar).
- Tests: `npm test -w module/termine`, DB-Teil mit `KERNEL_TEST_PG` (DB `termine_test`).
- Seite: Die Links in den Mails zeigen auf `<basisUrl>/termine/storno?token=…`, `/termine/angebot?token=…`, `/termine/bestaetigen?token=…`. Die Seite muss diese drei Ziele bereitstellen: `token` aus dem Link lesen und per POST an `/api/termine/<zweck>` schicken. Ein GET auf das Ziel verbraucht nichts (Mail-Scanner rufen Links ab).
- DSGVO-Lücke: `export`/`loeschen` erfassen nur Buchungen mit `nutzer_id`. Anonyme Buchungen und Wartelisten-Einträge (nur E-Mail) gehören nicht dazu.
