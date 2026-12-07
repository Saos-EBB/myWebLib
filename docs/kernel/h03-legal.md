# H03 Modul legal

**Ziel:** Versionierte Rechtstexte (AGB, Datenschutz, Impressum) je Kunde und Einwilligungen, die nur angehängt werden. Grundlage für auth (Zustimmung bei Registrierung) und Bestellungen (AGB-Fassung zur Bestellung).

**Wartet auf:** H01. **Thread:** legal+auth.

## Vertrag
- `name: "legal"`, keine requires.
- `dbPorts`: `legal.current_versions()`, `legal.record_consent(uuid, text[])`, `legal.record_own_consent(text[])`.
- Routen: `GET <prefix>/legal/:kind` (aktuelle Fassung, Sprache aus Query, Standard aus client.json).

## Quelle
- Texte heute: S3 `clients/<slug>/site.json → legal` (Stand-Angaben, z. B. `clients/maschenwerk/site.json:94`), S4 `skeletons/s4-community/backend/src/modules/core/auth/seeds/agb.seed.ts`.
- Vorbild: yb-java `mod-legal/.../db/legal/001.sql`, `002.sql`, `LegalImport.java`; Snippet Reusable `db/datenschutz-loeschung/rechtstexte-versioniert-mit-einwilligung`.

## PRs
1. Migration `001.sql`: `documents` (UNIQUE kind, lang, version; sha256), `consents` nur INSERT (Trigger verbietet UPDATE/DELETE), Ports als SECURITY DEFINER. Tests: gleicher Text = gleiche Version, anderer Text = neue Version, Einwilligung auf alte Fassung bleibt.
2. Import beim Start aus `clients/<slug>/legal/<kind>.<lang>.md` (CRLF → LF, Rand getrimmt), Route, DSGVO-Hook (Export der eigenen Einwilligungen, Löschen tut nichts: Nachweispflicht Art. 7 DSGVO).

## Offen (Frage an Saos, aus yb-java `docs/decisions.md:87`)
Widerruf einer Einwilligung ist nicht modelliert. Nicht bauen, bis entschieden.
