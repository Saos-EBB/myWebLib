# @mylib/modul-suche

Volltextsuche über die Inhalte anderer Module. Handoff: `docs/kernel/module/suche.md`.

Stand: Schritt 1 (Index-Tabelle, Trigramme, Suche mit Rechteprüfung). Offen: Schritt 2 (Hörer `katalog.produkt_geaendert`, `inhalte.seite_geaendert`, `board.antwort` füllen den Index; wartet, bis es die Module und ihre Event-Schemas gibt), Neuaufbau-Job, Config „welche Module“, Schritt 3 (BM25), UI.

- Tabelle `suche.eintraege` (PK `modul, ref_id`; `titel`, `text`, `pfad` nur relativ, `sichtbarkeit` = `oeffentlich` oder ein Recht, `besitzer`). Spalte `such_text` (lower(titel + text), generiert) mit GIN-Trigramm-Index.
- `pg_trgm` legt die Migration im Schema `suche` an (trusted extension, der DB-Eigentümer `mylib_migrator` darf das, kein Superuser). Gibt es die Erweiterung schon in einem anderen Schema, schlägt die Migration fehl: dann zuerst klären.
- `GET /api/suche?q=&limit=` öffentlich, 60/min je Adresse, `q` 2–100 Zeichen. Sichtbar: öffentlich; ohne Besitzer mit dem Recht aus `sichtbarkeit`; mit Besitzer (privat) nur der Besitzer. Treffer: Teilwort (ILIKE, `%`/`_` escapt) oder ähnliches Wort (`word_similarity`, Tippfehler), sortiert nach Ähnlichkeit.
- `indexiere(c, eintrag)` (Upsert, idempotent) und `entferne(c, modul, refId)` sind für die eigenen Hörer gedacht; andere Module importieren sie nicht, sie senden Events.
- DSGVO: `export` (Einträge mit `besitzer`), `loeschen` und Hörer `konto.geloescht` löschen sie.
- Tests: `npm test -w module/suche`, DB-Teil mit `KERNEL_TEST_PG` (DB `suche_test`, Rolle `suche`).
