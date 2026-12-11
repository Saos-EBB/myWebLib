# @mylib/modul-mitglieder

Mitgliederverwaltung mit SEPA-Lastschrift (A4s) und ohne Dienstplan (A4). Handoff: `docs/kernel/module/mitglieder.md`. Status `in-arbeit`, `bedarf` nicht gemessen. `braucht: ["rechnungen"]`, Version 0.2.0. Rechnung nur über `ctx.ports.rechnungen.offen_anlegen`. Keine Spalte `mandant`.

- Config (`tenant.module.mitglieder`): `loeschfristTage` (Standard `null` = Job tut nichts), `mahnstufen` (Standard `[]`), `csv` (Standard `null` = Import antwortet „CSV-Spalten in der Config festlegen“). Diese Werte legt Saos pro Verein fest, nie raten.
- Rechte: `mitglieder.lesen`, `mitglieder.verwalten`, `mitglieder.kasse`. Rollen (Obmann, Kassier) legt der Betrieb in den Kernel-Rollen an. Das Mitglied braucht keine Rolle: `GET /ich` und Einwilligungen sind `oeffentlich` mit eigener Prüfung (Nutzer angemeldet, `user_id` passt).
- Routen: feste Pfade (`/ich`, `/arten`, `/beitraege`, `/zahlungen`) neben `/:id`; der Router bevorzugt feste Segmente.
- `src/csv.ts`: `parseCsv` (Anführungszeichen, `""`, Umbrüche in Feldern; `zeile` = Beginn des Datensatzes, Kopfzeile = 1), `parseCent` (Zeichenkette → Cent, Tausendertrenner = das andere Zeichen), `parseDatum`.
- Beitrag: `rechnung_id` ist Text (kein Fremdschlüssel), `faellig` kommt aus der Port-Antwort, `betrag_cent` ist `bruttoCent` der Rechnung.
- Zahlung: Schlüssel = SHA-256 über `[datum, cent, zweck, name]` plus laufende Nr. gleicher Zeilen je Datei. Zuordnung mit `FOR UPDATE` auf den Beitrag, Import in einer Transaktion.
- Jobs (Cron Europe/Vienna): `mahnen` 06:30 (eine Stufe je Beitrag und Lauf, Mail-Schlüssel `mahnung-<beitrag>-<stufe>`), `loeschen` 03:45.
- DSGVO: `export` über `user_id`; `loeschen` setzt nur `user_id = null` (RECHTLICH OFFEN, siehe Handoff).
- Tests: `npm test -w module/mitglieder` mit `KERNEL_TEST_PG` (Fake-Modul `rechnungen` mit Port in `src/mitglieder.test-hilfe.ts`).
- SEPA (A4s): `src/sepa.ts` (reine Funktionen: `pruefeIban`, `pruefeGlaeubigerId`, `sequenzTyp`, `erzeugePain008`, Zeichensatz `sepaText`), Migration `sql/002.sql` (`mandat`, `lastschrift_lauf`, `lastschrift_posten`). Config `sepa` (alles `null` = Lauf abgelehnt, nie raten). Gezogen wird der Restbetrag; `lastschrift_posten.beitrag_id` ist unique (nie doppelt). Der Beitrag bleibt offen, bezahlt wird über den CSV-Abgleich. Prüfliste und Ablauf: `docs/kernel/module/mitglieder-sepa.md`.
- XSD nur lokal: `module/mitglieder/xsd/pain.008.001.08.xsd` oder `SEPA_XSD_PAIN008`, nie ins Repo (ignoriert) und nie herunterladen im Test; ohne Datei ist der XSD-Test übersprungen. Format nur nach pain.008.001.08 aus dem ISO-Schema nachgebaut, gegen die Bank-Version prüfen.
