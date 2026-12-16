# @mylib/modul-orte

Städte, Suche nach Namen, Umkreissuche mit PostGIS. Spec: `docs/kernel/module/orte.md`, Plan `docs/plan/status/N-orte.md`. Stand: `status: "in-arbeit"`, `bedarf` noch nicht gemessen (`npm run messen` braucht eine Instanz mit PostGIS, die Standard-Test-Instanz hat keins).

- Manifest: `src/index.ts`. Schema/Rolle `orte`, Tabelle `ort`, Recht `orte.verwalten`, keine Events, Jobs, Secrets. `daten: "keine"` (Ortsdaten, kein Personenbezug), darum kein `export`/`loeschen`.
- Config (`tenant.module.orte`, strict): `laender` (Namen wie in der Quelle, z. B. `Austria`; `null` = alle) und `datenquelle` (Serverpfad zu einer CSV `name,country,region,population,lat,lng,is_capital`, Kopfzeile Pflicht; `null` = kein Import). Werte legt der Betrieb je Kunde fest.
- PostGIS: `sql/superuser.sql` (nur `CREATE EXTENSION`) läuft einmalig als Superuser, `sql/001.sql` bricht ohne Extension ab. PostGIS-Typ und -Funktionen liegen in `public` und stehen im SQL mit `public.` davor. Die DB-Tests brauchen ein Image mit PostGIS (`postgis/postgis:16-3.4@sha256:44126d87…`, wie CI-Job `s4`), sonst springen sie sichtbar über.
- `punkt` entsteht nur im Import (`UPSERT` in `src/index.ts`, `ST_MakePoint(lng, lat)`, Länge zuerst). `UNIQUE (land, name, lat, lng)` hält die IDs über Importe stabil. Die Rolle hat kein DELETE: Orte verschwinden nie, damit gespeicherte `ortId` gültig bleiben.
- CSV: `src/csv.ts` (RFC 4180, BOM/CRLF, Zeilennummern, Fehlertexte ohne Zeileninhalt, höchstens 50 Fehler). Herkunft: S4 `seed-cities.ts`.
- Routen: `GET /api/orte/suche?q=&land=` (öffentlich, `q` 2–100 Zeichen, escaptes `ILIKE`, 10 Treffer, ohne Koordinaten), `POST /api/orte/import`, `GET /api/orte/stand` (`orte.verwalten`).
- Port `im_umkreis`: Eingabe `{ punkt: { ortId } | { lat, lng }, km, max }` (strict), Ausgabe nur `ortId, name, entfernung` in Stufen (`src/entfernung.ts`, aus S4). Nie Meter, Kilometer oder Koordinaten ausgeben (Begründung „kein Orakel“). Freigabe-Regeln („Stadt verbergen“) gehören den Aufrufern (profil, matching, board).
- UI: `ui/bloecke.tsx` (Block `orte.auswahl`, schreibt die `ortId` in ein verstecktes Feld; Logik in `ui/combobox.ts`, ohne Browser testbar), `ui/admin.tsx` (`/admin/orte`), `css/orte.css` nur Tokens (Token-Lint läuft in `npm test`).
- Tests: `npm test -w module/orte`, mit `KERNEL_TEST_PG` auf einer Instanz mit PostGIS (ohne PostGIS schlägt `before` fehl, kein Überspringen).

Noch nicht: Städte-Datei (GeoNames ist CC BY 4.0, nicht auf der Lizenzliste), Löschen beim Import, weitere Ports, Rate-Limit auf der Suche, `bedarf`.
