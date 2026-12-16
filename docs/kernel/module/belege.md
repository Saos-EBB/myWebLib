# Modul `belege`

Gruppe: Arbeit und Automatisierung · Plan A5 · Status live

Rechnungsdaten aus hochgeladenen Belegen lesen: E-Rechnung (ZUGFeRD/Factur-X/XRechnung) ohne KI, PDF mit Text per lokalem Sprachmodell, alles Unsichere auf eine Prüfliste. Umsetzung und Details: `module/belege/AGENTS.md`.

## Abhängigkeiten

- braucht: `upload` (Event `upload.hochgeladen`, Port `lesen`)
- Kernel-Dienste: `ctx.db`, `ctx.jobs`, `ctx.audit`, `llmStructured` (Ollama)
- Pakete: `pdfjs-dist` 6.5.438 (Apache-2.0), `fast-xml-parser` 5.12.1 (MIT)
- Bildmodell (A5v) über `llmStructured` mit `timeoutMs`; Ollama mit `qwen2.5vl:7b` (Apache-2.0)

## Bringt mit

**Routen**
- GET /api/belege?status=, GET /api/belege/:id, PUT /api/belege/:id (belege.pruefen)
- GET /api/belege/export.csv?von=&bis= (belege.exportieren)

**Tabellen** (Schema `belege`): beleg (id, upload_id, besitzer, status, quelle, grund, lieferant, rechnungsnummer, datum, netto_cent, ust_cent, brutto_cent, waehrung, uid, bestaetigt_von)

**Rechte:** `belege.pruefen`, `belege.exportieren`

**UI (Admin, `ui.admin`, Bausteine aus `@mylib/web`):** `/admin/belege` (Prüfliste, Filter Status, Standard `pruefen`; Grund in Worten), `/admin/belege/:id` (Felder korrigieren, „Bestätigen“ ruft `PUT`; Beträge als Text „120,50“, in der UI per String-Zerlegung zu Cent, die Plausi macht der Server), `/admin/belege/export` (von/bis, Download des CSV, Hinweis auf das Platzhalter-Format). Die Original-Datei öffnet `/api/upload/dateien/<upload_id>` (Modul upload): wer prüft, braucht `belege.pruefen` **und** `upload.lesen`.

**Config (zod):** `formular`, `modell`, `bildModell`, `bildTimeoutMs`, `ollamaUrl`, `csv.spalten`, `csv.trennzeichen`

**Status:** `neu` → `erkannt` | `pruefen` | `braucht_bild` (Foto, wartet auf den Job `bild`, nacheinander) → `erkannt` | `pruefen` → (Mensch) `bestaetigt`. Quelle `xml`, `text`, `bild`. Gescannte PDFs: `pruefen`, Grund `scan_pdf`. Bild- und Text-Belege kommen erst nach Bestätigung in den CSV-Export.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| beleg | besitzer, lieferant (kann eine Person sein), rechnungsnummer, uid | Buchhaltungsbelege auswerten | gesetzlich |

## Events

Hört: `upload.hochgeladen` · Sendet: –

## Offen

- **CSV-Format:** Spalten und Schreibweise (Komma, Datum, Reihenfolge) sind ein PLATZHALTER, bis Saos das Format mit dem Steuerberater klärt.
- UID-Prüfung nur als Format (AT streng, andere Länder grob), keine Prüfziffer und keine VIES-Abfrage.
- Betragsgrenze `integer` (rund 21,4 Mio. EUR je Betrag), größere Beträge landen auf `pruefen`.
- Modellbedarf (`qwen2.5vl:7b`, RAM/VRAM) braucht echtes Ollama (`npm run messen:modelle`). Gescannte PDFs ohne Textebene haben kein Bildmodell (v1), tesseract.js entfällt laut Spec.
