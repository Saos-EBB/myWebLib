# @mylib/modul-medien

Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung. Handoff: `docs/kernel/module/medien.md`.

Stand: Schritt 1 (Manifest, Tabelle, Speicher `datei`, Auslieferung), Schritt 2 (Upload, Magic Bytes, Varianten-Job). Offen: S3 (Schritt 3), UI, Audit (k07).

- Tabelle `medien.medien` (id, besitzer, typ, bytes, status, varianten jsonb). Ausgeliefert wird nur, was in `varianten` steht, nie ein ungeprüftes Original.
- Upload `POST /api/medien` (Recht `medien.hochladen`): Datei direkt als Body (`fetch(url, { method: "POST", body: file })`), Kernel-Route `roh` mit `maxBytes` aus der Config. Typ nur über Magic Bytes (`src/pruefung.ts`), sonst 400. Original liegt als Variante `original` im Speicher (nie ausgeliefert), Antwort 202 `{ id, status: "wartet" }`.
- Job `varianten` (sharp, `src/varianten.ts`): je Config-Eintrag WebP mit höchstens der Breite, nie vergrößert, nach EXIF gedreht, Metadaten weg, Pixelgrenze 25 MP. Danach `status = fertig`, Event `medien.hochgeladen { id, besitzer, varianten }`, Original gelöscht. Kaputtes Bild: `status = fehler`, Original weg, kein neuer Versuch. Cron `nachholen` (alle 10 min) reiht hängende `wartet` älter als 5 min neu ein.
- `GET /api/medien/:id` (Status) und `DELETE /api/medien/:id` nur für den Besitzer, sonst 404.
- Event `medien.geloescht { id, besitzer }` je gelöschter Zeile, in derselben tx wie das DELETE (Besitzer löscht, `loeschen`, `konto.geloescht`). Eine Wiederholung findet keine Zeile mehr und sendet nichts.
- sharp 0.35.5 läuft nach `npm ci --ignore-scripts` (vorgebaute `@img/sharp-*`-Pakete, kein Install-Skript); in den Tests so geprüft.
- `GET /medien/:id/:variante` öffentlich, `Cache-Control: immutable`, `Content-Security-Policy: default-src 'none'; sandbox`.
- Speicher (`src/speicher.ts`): Schlüssel nur `<uuid>/<variante>` (`a-z0-9-`), aufgelöster Pfad muss unter der Wurzel liegen. Schreiben über Temp-Datei + rename.
- Config (`tenant.json` → `module.medien`): `speicher { art: "datei", pfad }` (Standard `daten/medien`, relativ zum Arbeitsordner des Prozesses), `maxBytes` (10 MB), `typen` (jpeg, png, webp), `varianten` (Name → max. Breite, Standard `klein` 320, `mittel` 800, `gross` 1600; `original` reserviert).
- DSGVO: `export` liefert Metadaten + Pfade, `loeschen` und Hörer `konto.geloescht` löschen erst Dateien, dann Zeilen (idempotent).
- Tests: `npm test -w module/medien`, DB-Teil mit `KERNEL_TEST_PG` (legt DB `medien_test`, Rollen `konto`, `dsgvo`, `medien`, `hoerer` an und räumt ab). Enthält den Strukturtest `modulImporte` über `module/`.
