# Modul `upload`

Gruppe: Arbeit und Automatisierung · Plan A2

Formular-Uploads mit Limits, Endungs-Allowlist, Magic Bytes, Neukodieren von Bildern und Download nur für Berechtigte. Umsetzung und Details: `module/upload/AGENTS.md`.

## Abhängigkeiten

- braucht: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, Port `lesen`
- wird gebraucht von: A2v (Virenscan), A5 über Event `upload.hochgeladen`

## Bringt mit

**Routen**
- POST /api/upload/:formular (upload.hochladen)
- GET /api/upload/dateien/:id (angemeldet, Besitzer oder upload.lesen)

**Tabellen** (Schema `upload`): dateien (id, formular, originalname, typ, groesse, sha256, besitzer, erstellt)

**Rechte:** `upload.hochladen`, `upload.lesen`

**Config (zod):** `verzeichnis`, `maxDateiBytes`, `maxDateien`, `maxFelder`, `maxPixel`, `formulare`

**Ports:** `lesen` ({ id }) → Bytes + Metadaten oder null. Der Port prüft keine Nutzerrechte, der Aufrufer ist verantwortlich.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| dateien | besitzer, originalname, Dateiinhalt | Entgegennahme von Unterlagen | bis Löschung |

## Events

Sendet: `upload.hochgeladen` · Hört: `konto.geloescht`

Erlaubte Endungen je Formular: `pdf`, `jpg`, `jpeg`, `png`; andere machen die Config ungültig.

## Abhängige Pakete

`busboy` 1.6.0 (MIT), `file-type` 22.3.0 (MIT), `@types/busboy` 1.5.5 (MIT, dev), `sharp` wie `medien`.

## Offen

Virenscan (A2v), UI, `bedarf` messen.
