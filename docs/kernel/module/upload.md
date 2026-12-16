# Modul `upload`

Gruppe: Arbeit und Automatisierung · Plan A2

Formular-Uploads mit Limits, Endungs-Allowlist, Magic Bytes, Neukodieren von Bildern und Download nur für Berechtigte. Umsetzung und Details: `module/upload/AGENTS.md`.

## Abhängigkeiten

- braucht: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, Port `lesen`
- nutzt, wenn aktiv: `virenscan` (Port `pruefe`)
- wird gebraucht von: A5 über Event `upload.hochgeladen`

## Bringt mit

**Routen**
- POST /api/upload/:formular (upload.hochladen)
- GET /api/upload/dateien/:id (angemeldet, Besitzer oder upload.lesen)
- GET /api/upload/dateien (upload.lesen; Query `formular`, `vor`, `limit`; Metadaten für die Verwaltung)

**UI:** Seite `/upload/:formular` (upload.hochladen), Admin `/admin/upload` „Dateien“ (upload.lesen).

**Tabellen** (Schema `upload`): dateien (id, formular, originalname, typ, groesse, sha256, besitzer, erstellt, scan)

**Rechte:** `upload.hochladen`, `upload.lesen`

**Config (zod):** `verzeichnis`, `maxDateiBytes`, `maxDateien`, `maxFelder`, `maxPixel`, `formulare`

**Ports:** `lesen` ({ id }) → Bytes + Metadaten oder null. Der Port prüft keine Nutzerrechte, der Aufrufer ist verantwortlich.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| dateien | besitzer, originalname, Dateiinhalt | Entgegennahme von Unterlagen | bis Löschung |

## Events

Sendet: `upload.hochgeladen` (sobald die Datei auslieferbar ist), `upload.scan_angefordert` (intern) · Hört: `konto.geloescht`, `upload.scan_angefordert`

Erlaubte Endungen je Formular: `pdf`, `jpg`, `jpeg`, `png`; andere machen die Config ungültig.

## Virenscan (A2v)

Nur wenn `virenscan` im Manifest des Kunden aktiv ist; sonst ist `scan` NULL und alles wie vorher.
- Neue Datei: `scan = 'ungeprueft'`, Event `upload.scan_angefordert` in derselben Transaktion wie der INSERT (Outbox, mit Wiederholungen der Queue). Der Hörer liest die Bytes und ruft `ctx.ports.virenscan.pruefe`.
- `sauber` → `scan = 'sauber'`, erst dann Event `upload.hochgeladen`. `infiziert` → Datei gelöscht, Zeile bleibt (`scan = 'infiziert'`). `fehler` → `scan` bleibt `ungeprueft`, der Hörer wirft, die Queue wiederholt.
- Job `scannen` (alle 15 Minuten) holt Dateien nach, die länger als 5 Minuten `ungeprueft` sind (z. B. clamd lange aus, nach den Wiederholungen der Queue).
- Fail closed: Download (404) und Port `lesen` (null) liefern nur bei `scan IS NULL OR scan = 'sauber'`.
- Betrieb von clamd: `docs/kernel/module/virenscan.md`.

**Später buchen oder abbuchen:** Dateien aus der Zeit ohne `virenscan` (`scan` NULL) bleiben ungescannt und auslieferbar; ein Nachscan ist nicht gebaut. Wird `virenscan` abgebucht, bleiben `ungeprueft`-Dateien gesperrt (fail closed) und ihr `upload.hochgeladen` kommt erst, wenn das Modul wieder aktiv ist und der Nachhol-Job sie prüft.

## Abhängige Pakete

`busboy` 1.6.0 (MIT), `file-type` 22.3.0 (MIT), `@types/busboy` 1.5.5 (MIT, dev), `sharp` wie `medien`.

## Offen

Nichts. (Weggelassen: Liste der eigenen Dateien, Einzel-Löschen, Nachscan alter Dateien, Fortschrittsbalken, Upload als Block; Details `docs/plan/status/F-upload.md`.)
