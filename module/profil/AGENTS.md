# @mylib/modul-profil

Öffentliches Profil zum Konto. Handoff: `docs/kernel/module/profil.md`.

Stand: Schritt 1 (Manifest, Tabelle `profil.profile`, Routen, Event-Snapshot) und Schritt 2 (Bild über `medien`, Seiten). export/loeschen ruft k06 auf, Moderation schreibt ins Audit (k07). Offen: `orte` (PostGIS-Entscheidung).

- Routen: `GET /api/profil/:id` (öffentlich, sichtbar nach `sichtbarkeit`; eigenes und `profil.moderieren` immer; privat und unbekannt beide 404), `PUT /api/profil` (eigenes, Sitzung nötig, legt an oder ersetzt), `PUT /api/profil/:id` (Recht `profil.moderieren`, `grund` Pflicht, ändert nur vorhandene Profile, `bild: null` entfernt das Bild; Audit `moderiert` mit Grund und geänderten Feldern), `PUT /api/profil/bild { medienId | null }` (eigenes, nur bei vorhandenem Profil).
- Config (`tenant.module.profil`): `sichtbarkeit` (Standard `angemeldet`), `pflichtfelder` (Schlüssel in `felder`, die beim eigenen Speichern nicht leer sein dürfen).
- Kein Port `profil.snapshot`: Ports sind nicht entschieden. Andere Module bekommen den Snapshot `{ id, anzeigename, bildMedienId, sichtbarkeit }` per Event `profil.geaendert`.
- `konto.geloescht` löscht das Profil (idempotent). `user_id` ohne Fremdschlüssel, weil `konto` ein anderes Schema ist.
- Bild: profil fragt `medien` nie ab. Der Hörer `medien.hochgeladen` merkt sich `{ id, besitzer, varianten }` in `profil.bilder`. `PUT /api/profil/bild` setzt ein bekanntes eigenes Medium sofort (fremdes: 400); ein noch unbekanntes (Varianten-Job läuft) landet in `bild_wartet` und der Hörer setzt es, wenn das Event mit passendem Besitzer kommt. Antwort `{ wartet, profil }`. `GET` liefert `bild: { id, varianten: { name: "/medien/<id>/<name>" } }`.
- `medien.geloescht { id, besitzer }` leert `bild_medien_id`/`bild_wartet` und löscht den Snapshot in `bilder` (idempotent, sendet `profil.geaendert`).
- Seiten (`ui/seiten.tsx`): `/profil/:id` öffentlich (Daten schützt die API), `/profil/bearbeiten` angemeldet (Name, „Über mich“ = Feld `ueber_mich`, Sichtbarkeit, Bild hochladen per `POST /api/medien` und entfernen). CSS `css/profil.css`, nur Tokens; `npm test` prüft per Token-Lint.
- `nutzt: ["medien"]`; `orte` kommt dazu, wenn es das Modul gibt.
- Tests: `npm test -w module/profil`, gegen Postgres mit `KERNEL_TEST_PG`. Der Test prüft auch `modulImporte` über ganz `module/` und `fkOhneIndex` fürs Schema.
