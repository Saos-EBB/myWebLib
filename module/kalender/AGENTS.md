# @mylib/modul-kalender

Termine, Erinnerungen, iCal und CalDAV-Sync. Handoff: `docs/kernel/module/kalender.md`.

Stand: Schritt 1 (Manifest, Termine, iCal-Abo). Offen: Erinnerungen per Cron (Schritt 2), CalDAV mit tsdav (Schritt 3), Port `kalender.verfuegbar` (Schritt 4, Ports nicht entschieden), Hörer `automation.aktion` (Modul automation gibt es noch nicht), Aufräumen nach 12 Monaten, UI, Audit (k07).

- Tabellen `kalender.termine` (besitzer, titel, ort, beschreibung, teilnehmer text[], beginn/ende timestamptz) und `kalender.ical_abos` (besitzer, token_hash).
- Routen (Recht `kalender.verwalten`, nur eigene Termine, fremde → 404): `GET /api/kalender/termine?von&bis` (Überschneidung, Standard: 31 Tage zurück bis 400 Tage), `POST` (201 `{ id }`, Event `kalender.termin_angelegt` in derselben tx), `PUT|DELETE /api/kalender/termine/:id`. Zeiten nur ISO mit Offset (`2027-02-01T09:00:00+01:00`), gespeichert absolut.
- iCal-Abo: `POST /api/kalender/abo` → `{ pfad }` mit 32-Byte-Token (nur in dieser Antwort, in der DB SHA-256; ein neuer ersetzt den alten), `DELETE /api/kalender/abo` widerruft. `GET /api/kalender/ics/:token` öffentlich, 30/min je Adresse, `text/calendar`, Termine ab einem Jahr zurück.
- iCal (`src/ical.ts`, ohne Paket): nur UTC-Zeiten (kein VTIMEZONE nötig, Sommerzeit macht die App), TEXT escapt, Zeilen auf 75 Bytes gefaltet ohne UTF-8 zu zerschneiden, CRLF.
- DSGVO: `export` (Termine + ob ein Abo existiert), `loeschen` und Hörer `konto.geloescht` löschen Termine und Abo.
- Tests: `npm test -w module/kalender`, DB-Teil mit `KERNEL_TEST_PG` (DB `kalender_test`, Rollen `konto`, `dsgvo`, `kalender`).
