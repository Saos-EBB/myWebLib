# @mylib/modul-belege

Rechnungsdaten aus hochgeladenen Belegen (A5). Handoff: `docs/kernel/module/belege.md`. Status `in-arbeit`, `bedarf` nicht gemessen. `braucht: ["upload"]`, die Datei kommt nur über den Port `upload.lesen`.

- Config (`tenant.module.belege`): `formular` (Pflicht, Name des upload-Formulars), `modell` (`qwen2.5vl:7b`), `ollamaUrl` (sonst `OLLAMA_URL`), `csv.spalten` (Standard = PLATZHALTER `datum, lieferant, rechnungsnummer, netto, ust, brutto`, offen bis Saos das Format mit dem Steuerberater klärt), `csv.trennzeichen` (`;`).
- Ablauf: Event `upload.hochgeladen` (nur Formular aus der Config) → Zeile `beleg` (Status `neu`, je Upload-ID einmalig) + Job `verarbeiten` (idempotent, `UPDATE … WHERE status = 'neu'`).
- Stufe 1 (`src/xml.ts`): PDF mit Anhang `factur-x.xml`, `zugferd-invoice.xml`, `xrechnung.xml` (ohne Groß-/Kleinschreibung) → fast-xml-parser, CII und UBL, Beträge per String-Zerlegung in Cent (`src/geld.ts`). Kein LLM, `quelle = xml`.
- Stufe 2 (`src/pdf.ts`): Text der ersten 20 Seiten (höchstens 20000 Zeichen) → `llmStructured` mit festem Schema, `quelle = text`. Der Text steht zwischen Markern im Prompt und gilt als Daten; das LLM hat keine Werkzeuge. Scan (unter 20 Zeichen Text) und Fotos → `braucht_bild` (A5v), kein LLM.
- Plausi (`src/plausi.ts`, `plausi()`): alle Felder da, netto + ust = brutto centgenau, Datum nicht in der Zukunft (Europe/Vienna), UID: AT streng `^ATU\d{8}$` (ohne Prüfziffer), andere Länder grob (`^[A-Z]{2}[A-Z0-9]{2,12}$`). Erfolg → `erkannt`, sonst `pruefen` mit `grund` (Codes wie `summe_stimmt_nicht`, `datum_in_zukunft`, `uid_format`, `fehlt_<feld>`, `llm_antwort_ungueltig`, `llm_fehler`, `pdf_unlesbar`).
- Routen: `GET /api/belege?status=`, `GET /api/belege/:id`, `PUT /api/belege/:id` (alle `belege.pruefen`; PUT prüft Felder mit zod und die Plausi erneut, Fehler 400, sonst `bestaetigt` + Audit `beleg_bestaetigt`), `GET /api/belege/export.csv?von=&bis=` (`belege.exportieren`; nur `bestaetigt` und `erkannt` aus XML (`quelle = xml`); LLM-Belege (`quelle = text`) erst nach Bestätigung, weil Prompt-Injection stimmige falsche Beträge liefern kann, Datum inklusive).
- CSV: Spalten und Reihenfolge aus der Config (`netto|ust|brutto` als Text mit Komma, `*_cent` als ganze Cent), Zellen in Anführungszeichen, Textzellen mit `= + - @ Tab CR` am Anfang bekommen einen Apostroph. Betragsspalten werden nicht entschärft (selbst erzeugt, keine Formel möglich).
- Beträge: Spalten `integer` (Grenze ±2147483647 Cent, rund 21,4 Mio.), JSON immer Ganzzahl.
- DSGVO: `export`/`loeschen` über `besitzer` (Besitzer der Upload-Datei). Die Datei selbst löscht `upload`.
- Pakete: `pdfjs-dist` 6.5.438 (Apache-2.0), `fast-xml-parser` 5.12.1 (MIT). pdfjs-dist hat `@napi-rs/canvas` (MIT) als optionale Abhängigkeit; das Modul rendert nie und importiert es nicht.
- Tests: `npm test -w module/belege`, DB-Teil mit `KERNEL_TEST_PG` (DB `belege_test`); Dokumente entstehen zur Laufzeit mit pdfkit/sharp.
