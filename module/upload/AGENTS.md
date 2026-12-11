# @mylib/modul-upload

Formular-Uploads (Bewerbung, Anhänge) mit Limits, Magic-Byte-Prüfung und geschütztem Download. Handoff: `docs/kernel/module/upload.md`. Status `in-arbeit`, `bedarf` noch nicht gemessen (null).

- `medien` bleibt unverändert: dort öffentliche Bildvarianten, hier private Dateien. Keine Spalte `mandant`, Trennung pro Instanz.
- Tabelle `upload.dateien` (id, formular, originalname, typ, groesse, sha256, besitzer, erstellt). `typ`, `groesse`, `sha256` gelten für die gespeicherten Bytes.
- Upload `POST /api/upload/:formular` (Recht `upload.hochladen`), `multipart/form-data`. Der Kernel liest den Body begrenzt (Route `roh`, Obergrenze = alle Dateien + Felder + 64 KB), busboy zerlegt ihn in `src/index.ts`. Erst wenn alle Dateien geprüft sind, wird gespeichert; eine abgelehnte Datei lehnt den ganzen Upload ab.
- Antworten: 201 `{ dateien: [{ id, name, typ, groesse }] }`, unbekanntes Formular 404, über Limit (Dateigröße, Anzahl, Felder) 413, Endung nicht erlaubt / Magic Bytes passen nicht / Bild nicht dekodierbar oder über `maxPixel` 415, ohne Login 401, ohne Recht 403.
- Prüfung (`src/pruefung.ts`): Endung in der Allowlist des Formulars, Inhalt per `file-type` passend zur Endung (`jpg` = `jpeg`), jpg/png mit sharp neu kodiert (nach EXIF gedreht, Metadaten weg, `limitInputPixels: maxPixel`). `file-type` ist ESM-only, daher dynamischer `import()` im CommonJS-Build.
- Speicher (`src/speicher.ts`): `<verzeichnis>/<uuid>`, Name nie aus der Anfrage, aufgelöster Pfad muss unter der Wurzel liegen, Modus 0600/0700. Verzeichnis außerhalb des Webroots.
- Download `GET /api/upload/dateien/:id`: angemeldet (401), Besitzer oder Recht `upload.lesen`, sonst 404. Header `Content-Type` (gespeichert), `Content-Disposition: attachment; filename="<bereinigt>"` (nur `A-Za-z0-9._-`), `X-Content-Type-Options: nosniff`. Die Route ist `oeffentlich` markiert und prüft den Login selbst, weil sie zwei Rechte zulässt.
- Event `upload.hochgeladen { id, formular, typ, groesse, sha256, besitzer }` je Datei in derselben tx wie der INSERT (Anschluss für A2v, A5). Hört `konto.geloescht`.
- Audit `upload_abgelehnt` (ziel = Formular, details.grund = `zu_gross` | `endung` | `inhalt` | `bild`), nie Inhalt oder Originalname. Ein 413 schon im Kernel (Body über der Gesamtgrenze) schreibt keinen Audit-Eintrag.
- Port `upload.lesen` (AP): Eingabe `{ id: uuid }`, Ausgabe `{ id, formular, originalname, typ, groesse, sha256, besitzer, bytes: Buffer } | null` (unbekannte ID oder fehlende Datei → null). Liest über `DateiSpeicher` (Pfadschutz). **Keine Nutzerprüfung:** der aufrufende Code (anderes Modul) prüft Rechte selbst.
- Virenscan (A2v, `nutzt: ["virenscan"]`, Migration `002.sql`: Spalte `scan` NULL | ungeprueft | sauber | infiziert | fehler): Ist `ctx.ports.virenscan` aktiv, bekommt jede neue Datei `scan = 'ungeprueft'` und in derselben tx das interne Event `upload.scan_angefordert { id }` (statt `upload.hochgeladen`). Der eigene Hörer `scanne` ruft `pruefe`: `sauber` → `scan = 'sauber'` + Event `upload.hochgeladen`; `infiziert` → Datei löschen, Zeile bleibt; `fehler`/Port-Fehler → wirft (Queue wiederholt), `scan` bleibt `ungeprueft`. Job `scannen` (alle 15 min, singleton) holt `ungeprueft` älter als 5 min nach (höchstens 20 je Lauf). Fail closed: Download (404) und `lesen` (null) nur bei `scan IS NULL OR scan = 'sauber'`. Nicht gebucht: `scan` NULL, Verhalten wie A2.
- DSGVO: `export` (Metadaten je Besitzer), `loeschen` (Dateien, dann Zeilen).
- Config (`tenant.json` → `module.upload`): `verzeichnis` (`daten/upload`), `maxDateiBytes` (10 MB), `maxDateien` (5), `maxFelder` (20), `maxPixel` (50 000 000), `formulare` (Name → `{ endungen }`).
- Tests: `npm test -w module/upload`, DB-Teil mit `KERNEL_TEST_PG`.

Erlaubte Endungen in `formulare.*.endungen` sind `pdf`, `jpg`, `jpeg`, `png` (das, was das Modul prüfen kann); andere machen die Config ungültig.
