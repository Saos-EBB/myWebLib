# Modul `termine`

Gruppe: Arbeit und Automatisierung · A3 · Status live

Terminbuchung für Praxis, Salon, Werkstatt: freie Slots aus Öffnungszeiten, Buchung ohne Konto, Warteliste, Erinnerung, No-Show-Zähler. Das Modul `kalender` bleibt unverändert (persönliche Kalender); `termine` ist die öffentliche Buchung.

## Abhängigkeiten

- braucht: –
- Kernel-Dienste: `ctx.db`, `ctx.mail`, `ctx.audit`, Cron
- Pakete: `rrule` 2.8.1 (BSD-3-Clause), `ical-generator` 11.1.4 (MIT)

## Ablauf

1. Slots: `GET /api/termine/slots`. Eine SQL-Abfrage: Öffnungen als `tstzmultirange` minus `range_agg` der aktiven Buchungen.
2. Buchung: `POST /api/termine/buchung`. Doppelbuchung verhindert `EXCLUDE USING gist` (nur Status `bestaetigt`/`gehalten`, kein `now()`); die Verletzung (`23P01`) wird 409 `konflikt`. Mail mit .ics und Storno-Link.
3. Storno per Link: Slot frei, der älteste passende Wartelisten-Eintrag (`wunsch @> zeitraum`) bekommt den Slot `halteMinuten` lang gehalten und eine Mail mit Angebots-Link. Nimmt er nicht an, setzt der Cron `halten-ablauf` auf `abgelaufen` und bietet dem nächsten an.
4. Erinnerung `erinnerungStunden` vorher mit Bestätigungs-Link; Anwesenheit `erschienen`/`nicht_erschienen` setzt der Verwalter, Nicht-Erscheinen zählt je E-Mail hoch.

## Links in Mails

32 Zufallsbytes, in der DB nur SHA-256, einmalig, mit Ablauf (Storno: `tokenTage`, Angebot: bis `gehalten_bis`, Bestätigung: bis Terminbeginn). Ungültig, abgelaufen, benutzt oder falscher Zweck: 410 und Audit `token_missbrauch` (Grund, kein Token).

## Seite

Die Links in den Mails zeigen auf `<basisUrl>/termine/storno|angebot|bestaetigen?token=…`. Die Seite muss diese Ziele bereitstellen: `token` aus dem Link lesen und per POST an `/api/termine/<zweck>` schicken. Ein GET verbraucht nichts (Mail-Scanner rufen Links ab).

## DSGVO-Lücke

`export` und `loeschen` erfassen nur Buchungen und Wartelisten-Einträge mit `nutzer_id` (angemeldet gebucht). Anonyme Einträge (nur E-Mail) sind nicht zuordenbar und bleiben bis zur Aufbewahrungsfrist; ein Löschjob dafür ist nicht gebaut.

## Zeit

Gespeichert in UTC. Öffnungszeiten laufen auf der Wanduhr in der Zeitzone aus `DTSTART;TZID=` (Standard der Doku: Europe/Vienna); über die Umstellung bleibt die Uhrzeit, die echte Dauer ist 1 Stunde länger oder kürzer. Mails zeigen Europe/Vienna.

Felder und Routen: `module/termine/AGENTS.md`.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| termin | name, email, nutzer_id | Terminbuchung | 365 Tage (Löschjob nicht gebaut) |
| warteliste | name, email, nutzer_id | Warteliste | 365 Tage (Löschjob nicht gebaut) |
| no_show | email | Zähler | 365 Tage (Löschjob nicht gebaut) |

Gebaut (F-termine): Seiten `/termine`, `/termine/storno|angebot|bestaetigen` (öffentlich, POST erst beim Klick), Admin `/admin/termine` (Anwesenheit), Leserouten `GET /api/termine/ressourcen` und `GET /api/termine/verwaltung`. Siehe `module/termine/AGENTS.md`.
