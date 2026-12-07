# @mylib/modul-medien

Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung. Handoff: `docs/kernel/module/medien.md`.

Stand: Schritt 1 (Manifest, Tabelle, Speicher `datei`, Auslieferung). Offen: Upload + Varianten-Job (Schritt 2), S3 (Schritt 3), UI, Audit (k07).

- Tabelle `medien.medien` (id, besitzer, typ, bytes, status, varianten jsonb). Ausgeliefert wird nur, was in `varianten` steht, nie ein ungeprüftes Original.
- `GET /medien/:id/:variante` öffentlich, `Cache-Control: immutable`, `Content-Security-Policy: default-src 'none'; sandbox`.
- Speicher (`src/speicher.ts`): Schlüssel nur `<uuid>/<variante>` (`a-z0-9-`), aufgelöster Pfad muss unter der Wurzel liegen. Schreiben über Temp-Datei + rename.
- Config (`tenant.json` → `module.medien`): `speicher { art: "datei", pfad }` (Standard `daten/medien`, relativ zum Arbeitsordner des Prozesses), `maxBytes` (10 MB), `typen` (jpeg, png, webp).
- DSGVO: `export` liefert Metadaten + Pfade, `loeschen` und Hörer `konto.geloescht` löschen erst Dateien, dann Zeilen (idempotent).
- Tests: `npm test -w module/medien`, DB-Teil mit `KERNEL_TEST_PG` (legt DB `medien_test`, Rollen `konto`, `medien` an und räumt ab). Enthält den Strukturtest `modulImporte` über `module/`.
