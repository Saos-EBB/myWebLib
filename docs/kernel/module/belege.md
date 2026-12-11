# Modul `belege`

Gruppe: Arbeit und Automatisierung · Plan A5 · Status in Arbeit

Rechnungsdaten aus hochgeladenen Belegen lesen: E-Rechnung (ZUGFeRD/Factur-X/XRechnung) ohne KI, PDF mit Text per lokalem Sprachmodell, alles Unsichere auf eine Prüfliste. Umsetzung und Details: `module/belege/AGENTS.md`.

## Abhängigkeiten

- braucht: `upload` (Event `upload.hochgeladen`, Port `lesen`)
- Kernel-Dienste: `ctx.db`, `ctx.jobs`, `ctx.audit`, `llmStructured` (Ollama)
- Pakete: `pdfjs-dist` 6.5.438 (Apache-2.0), `fast-xml-parser` 5.12.1 (MIT)
- wird gebraucht von: A5v (Bildmodell für `braucht_bild`)

## Bringt mit

**Routen**
- GET /api/belege?status=, GET /api/belege/:id, PUT /api/belege/:id (belege.pruefen)
- GET /api/belege/export.csv?von=&bis= (belege.exportieren)

**Tabellen** (Schema `belege`): beleg (id, upload_id, besitzer, status, quelle, grund, lieferant, rechnungsnummer, datum, netto_cent, ust_cent, brutto_cent, waehrung, uid, bestaetigt_von)

**Rechte:** `belege.pruefen`, `belege.exportieren`

**Config (zod):** `formular`, `modell`, `ollamaUrl`, `csv.spalten`, `csv.trennzeichen`

**Status:** `neu` → `erkannt` | `pruefen` | `braucht_bild` → (Mensch) `bestaetigt`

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
- UI (Prüfliste im Admin), A5v (Fotos und gescannte PDFs), `bedarf` messen.
