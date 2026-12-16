# @mylib/modul-bewertungen

Produktbewertungen mit Freigabe. Handoff: `docs/kernel/module/bewertungen.md`, Status: `docs/plan/status/N-bewertungen.md`.

Stand: Manifest, Tabelle, Routen, Freigabe, Wortfilter, `export`/`loeschen`, Block, Seite und Admin gebaut. Der Port `bestellung.kauf_pruefen` ist in `module/bestellung` gebaut und dort getestet; im Test von `bewertungen` ersetzt ein Fake-Modul `bestellung` den Port mit demselben Schema. `status` bleibt `in-arbeit`, bis `bedarf` gemessen ist (`npm run messen`, dann `npm run katalog`).

- Herkunft: `skeletons/s3-shop/backend/src/modules/core/shop` (Sterne 1 bis 5, Text höchstens 1000, eine Bewertung je Käufer und Artikel, Drosselung 30/h). Keyset-Cursor nach Reusable `keyset-pagination-opaker-cursor`. Neu gegenüber S3: Freigabe, Gast mit Bestell-Token, Löschen.
- Braucht `katalog` (Startreihenfolge, Produkt-IDs sind katalog-IDs; kein Aufruf) und `bestellung` (Port `kauf_pruefen`, Vertrag in `docs/kernel/verbindungen.md`). Nutzt `moderation.text_pruefen`, wenn aktiv.
- Routen (alle zod `strict`): `GET /api/bewertungen/:produktId?vor&limit` (öffentlich, 120/min; nur `frei`; `{ schnitt, anzahl, bewertungen, weiter, meine }`, keine `user_id`/`bestellung_id`; `limit` ≤ 50), `POST /api/bewertungen` (Sitzung oder `bestellToken`, sonst 401; kein Kauf 403; Upsert, Antwort 201 `{ id, status }`), `POST /api/bewertungen/eigene/loeschen` (204, keine Bewertung 404), `GET /api/bewertungen/admin?status&vor&limit`, `POST /api/bewertungen/:id/freigeben` (idempotent, 404 unbekannt), `DELETE /api/bewertungen/:id?grund=` (Grund Pflicht, Audit `bewertung_entfernt`). Freigeben und Entfernen brauchen `bewertungen.freigeben`; Audit `bewertung_freigegeben` je Wechsel.
- Status: `offen` oder `frei`. Neu `offen`, wenn `freigabeVorAnzeige` (Standard `true`, Laufzeit-Feld) oder der Wortfilter anschlägt; sonst `frei`. Erneut bewerten überschreibt und setzt den Status neu. Abgelehnt = gelöscht, der Grund steht im Audit.
- Eindeutig: `(produkt_id, bestellung_id)` und `(produkt_id, user_id)` (nur mit Konto). Schnitt und Anzahl werden aus den freien Zeilen berechnet, kein Zähler.
- Config: `freigabeVorAnzeige`, `bewertungenProStunde` (30, aus S3 übernommen).
- Events: sendet `bewertungen.eingegangen { id, produktId, sterne, status }` in derselben Transaktion, kein Hörer. Hört `konto.geloescht` (idempotent).
- Daten: `export` liefert die eigenen Bewertungen (alle Status), `loeschen` und `konto.geloescht` entfernen sie. Gastbewertungen (`user_id` NULL) bleiben, sie lassen sich nur mit dem Bestell-Token löschen.
- UI: Block `bewertungen.produkt` (`ui/bloecke.tsx`, Daten `{ produktId }`), Seite `/bewertungen/:produktId` (`?token=` füllt das Token-Feld vor), Admin `/admin/bewertungen`. CSS `css/bewertungen.css`, nur Tokens.
- Tests: `npm test -w module/bewertungen`, gegen Postgres mit `KERNEL_TEST_PG`. katalog, bestellung und moderation sind im Test Ersatzmodule mit denselben Port-Schemas. Der Test prüft auch `modulImporte` und `fkOhneIndex`.
