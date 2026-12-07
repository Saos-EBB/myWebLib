# @mylib/modul-profil

Öffentliches Profil zum Konto. Handoff: `docs/kernel/module/profil.md`.

Stand: Schritt 1 (Manifest, Tabelle `profil.profile`, Routen, Event-Snapshot). Offen: Seiten + Bild über `medien` (Schritt 2). export/loeschen ruft k06 auf, Moderation schreibt ins Audit (k07).

- Routen: `GET /api/profil/:id` (öffentlich, sichtbar nach `sichtbarkeit`; eigenes und `profil.moderieren` immer; privat und unbekannt beide 404), `PUT /api/profil` (eigenes, Sitzung nötig, legt an oder ersetzt), `PUT /api/profil/:id` (Recht `profil.moderieren`, `grund` Pflicht, ändert nur vorhandene Profile; Audit `moderiert` mit Grund und geänderten Feldern).
- Config (`tenant.module.profil`): `sichtbarkeit` (Standard `angemeldet`), `pflichtfelder` (Schlüssel in `felder`, die beim eigenen Speichern nicht leer sein dürfen).
- Kein Port `profil.snapshot`: Ports sind nicht entschieden. Andere Module bekommen den Snapshot `{ id, anzeigename, bildMedienId, sichtbarkeit }` per Event `profil.geaendert`.
- `konto.geloescht` löscht das Profil (idempotent). `user_id` ohne Fremdschlüssel, weil `konto` ein anderes Schema ist.
- `nutzt: medien, orte` steht noch nicht im Manifest: der Kernel lehnt unbekannte Namen in `nutzt` ab, auch wenn sie nicht aktiv sein müssten.
- Tests: `npm test -w module/profil`, gegen Postgres mit `KERNEL_TEST_PG`. Der Test prüft auch `modulImporte` über ganz `module/` und `fkOhneIndex` fürs Schema.
