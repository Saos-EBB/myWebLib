# @mylib/modul-kontakt

Kontaktformular, Anfragen, Angebote. Handoff: `docs/kernel/module/kontakt.md`. Stand: Schritt 1–3 (Formular, Admin + Angebote, Fristen-Job).

- `POST /api/kontakt` (öffentlich): Altcha Pflicht (Header `X-Altcha`, Aufgabe `GET /api/kernel/altcha`), 5 je Adresse in 10 min, Body strict (`name` ohne Steuerzeichen, `email`, `telefon?` nur Ziffern/+()/ .-, `nachricht`). Antwort immer `202 { ok: true }`, keine ID nach außen.
- Speichern, Event `kontakt.anfrage_eingegangen { id }` (ohne Personendaten) und Mail `neue-anfrage` an `config.empfaenger` (Layout `ctx.mail.layout`, Schlüssel `anfrage-<id>`) in einer tx.
- Admin (nur API): `GET /api/kontakt/anfragen?status=` (`kontakt.lesen`, neueste zuerst, max. 500, mit Angeboten), `POST /api/kontakt/anfragen/:id/angebot { text, betragCent? }` (`kontakt.beantworten`: Mail `angebot` an die anfragende Person, Anfrage → beantwortet, Audit `angebot_gesendet`), `PUT /api/kontakt/angebote/:id/entscheidung { status: angenommen|abgelehnt }` (Betrieb trägt die Antwort ein; Anfrage → abgeschlossen, Audit, Event `kontakt.angebot_angenommen { angebot, anfrage }` nur bei angenommen). Kein öffentlicher Annehmen-Link: die Person antwortet per Mail.
- Job `fristen-loeschen` (täglich 03:23 Wien): löscht Anfragen, deren `aktualisiert` (Eingang oder letzte Status-Änderung) älter als `aufbewahrungTage` ist, Angebote per Kaskade; Audit `abgelaufene_geloescht` mit Anzahl. Damit gehen auch anonyme Anfragen weg.
- Port `anfrage_lesen { id } → { nachricht } | null` (`ctx.ports.kontakt`, für Module mit `nutzt: ["kontakt"]`, ohne Rechteprüfung): liefert nur den Text, keine Kontaktdaten. Genutzt von `automation` (das Event trägt nur die ID).
- Config (`tenant.module.kontakt`): `empfaenger` (Pflicht), `aufbewahrungTage` (365, für den Löschjob), `telefonPflicht` (aus).
- Personendaten: `anfragen` (name, email, telefon, nachricht). Export/Löschen über `nutzer_id` (nur wer beim Senden angemeldet war), nicht über die Mail-Adresse: eine Adresse beweist nicht, wem sie gehört. Anonyme Anfragen räumt der Fristen-Job (Schritt 3) ab.
- Braucht `KERNEL_ALTCHA_SCHLUESSEL`, sonst startet der Kernel nicht.
- Tests: `npm test -w module/kontakt`, gegen Postgres mit `KERNEL_TEST_PG`.

UI (U-s2): Block `kontakt.formular` (`ui/bloecke.tsx`, Altcha-Löser aus `@mylib/web`, die App hängt ihn ans Seitenende) und `/admin/kontakt` (`ui/admin.tsx`, nur Lesen mit Status-Filter, Recht `kontakt.lesen`). Angebote schreiben und Entscheidung eintragen gehen nur per API.

Noch nicht: Angebots-Aktionen in der Verwaltung, Bestätigungsmail an die anfragende Person (nicht im Handoff). Frist rechtlich offen.
- Port `bloecke_pruefen` (U-s3): prüft `kontakt.formular` für `inhalte` (Daten `{ titel?, platzhalter?, knopf? }`, `strict`), damit das Formular auf jeder `inhalte`-Seite stehen kann (`fremdeBloecke`); ohne Daten wie vorher.
