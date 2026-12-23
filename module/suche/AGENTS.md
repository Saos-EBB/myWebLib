# @mylib/modul-suche

Volltextsuche über die Inhalte anderer Module. Handoff: `docs/kernel/module/suche.md`.

Stand: Schritte 1 bis 3 (Index mit Trigrammen, Quellen per Port und Event, BM25) und UI (siehe unten). Status `live`.

## Index
- Tabelle `suche.eintraege` (PK `modul, ref_id`; `titel`, `text`, `pfad` nur relativ, `sichtbarkeit` = `oeffentlich` oder ein Recht, `besitzer`, `laenge`). Spalte `such_text` (lower(titel + text), generiert) mit GIN-Trigramm-Index.
- Tabelle `suche.terme` (`modul, ref_id, term, anzahl`, Cascade auf `eintraege`): Wortstämme für BM25. `src/tokens.ts` (rein): klein, Umlaute gefaltet, camelCase getrennt, Stoppwörter de+en, leichtes Stemming (höchstens zwei Endungen, Stamm mindestens 4, `ss` bleibt), Titel zählt doppelt. Index und Anfrage nutzen dieselbe Funktion.
- `pg_trgm` legt die Migration im Schema `suche` an (trusted extension, der DB-Eigentümer `mylib_migrator` darf das, kein Superuser). Gibt es die Erweiterung schon in einem anderen Schema, schlägt die Migration fehl: dann zuerst klären.
- `indexiere(c, eintrag)` (Eintrag, `laenge` und `terme` in einer Transaktion, idempotent) und `entferne(c, modul, refId)` sind für die eigenen Hörer gedacht; andere Module importieren sie nicht.
- Zeilen aus Migration 001 haben `laenge 0` und keine Terme: sie bleiben über Trigramme findbar, der Neuaufbau (unten) füllt sie nach.

## Suche
`GET /api/suche?q=&limit=` öffentlich, gedrosselt je Adresse, `q` 2 bis 100 Zeichen, `limit` 1 bis 50. Sichtbar: öffentlich; ohne Besitzer mit dem Recht aus `sichtbarkeit`; mit Besitzer (privat) nur der Besitzer. Der Rechte-Filter steht zuerst im SQL, BM25 läuft nur über sichtbare Einträge. Kandidaten: Term-Treffer oder Teilwort (ILIKE, `%`/`_` escapt) oder ähnliches Wort (`word_similarity`, Tippfehler). Reihenfolge: BM25 (k1 1.4, b 0.75, technische Standardwerte), dann Ähnlichkeit, dann Alter. `N`, `avgdl` und `df` zählen den ganzen Index (nur die Reihenfolge sichtbarer Treffer hängt daran, es fließt kein Inhalt ab). Antwort `{ treffer: [{ modul, id, titel, pfad, auszug }] }`; `auszug` ist Klartext (bis 160 Zeichen um den ersten Treffer), die UI setzt ihn als Text, nie als HTML.

## Quellen: Port `suchindex`
Ein Modul, das durchsuchbar sein will, meldet den Port `suchindex` an und steht in `nutzt` von suche (heute `inhalte`; `katalog` und `board` ziehen mit ihren Paketen nach):
- `ein`: `{ id?: string (1 bis 200), nach?: string (1 bis 200) }` (strict).
- `aus`: `{ eintraege: Eintrag[] (höchstens 500), weiter: string | null }`, `Eintrag = { refId, titel, text, pfad, sichtbarkeit, besitzer }` (wie `Eintrag` hier ohne `modul`).
- Mit `id`: 0 oder 1 Eintrag (0 = gelöscht oder nicht mehr sichtbar, suche entfernt ihn). Ohne `id`: alle, seitenweise über `nach`/`weiter` (Neuaufbau).
- suche prüft jeden Eintrag zusätzlich mit dem eigenen Schema (fremde Daten an der Grenze): ungültige (z. B. Pfad `//host`) werden übersprungen, das Log nennt nur Modul und Anzahl.
- Config `tenant.module.suche.quellen` (Liste von Modulnamen) beschränkt die Quellen; fehlt sie, zählen alle aktiven Partner mit Port.
- Hörer `inhalte.seite_geaendert { pfad }`: fragt `inhalte.suchindex({ id: pfad })` und schreibt oder entfernt den Eintrag. Das Event ist nur der Auslöser; die Reihenfolge der Events ist egal, doppelte Zustellung ändert nichts.

## Neuaufbau
`POST /api/suche/neuaufbau` (Recht `suche.verwalten`, Body `{}`) → Job `neuaufbau` (singleton, kein Cron) → 202 `{ gestartet: true }`, Audit `neuaufbau_gestartet`. Der Job liest jede Quelle seitenweise, schreibt je Seite in einer Transaktion, löscht danach die Einträge dieser Quelle, die älter als der Start sind, und zuletzt die Einträge von Modulen, die keine Quelle (mehr) sind. Bricht das Lesen ab, wird nichts gelöscht (Wiederholung).

## UI
- Block `suche.suchfeld` (`ui/bloecke.tsx`, Daten `{ platzhalter?: string }`): GET-Formular `role="search"` nach `/suche`, funktioniert ohne JavaScript. Der Block ist ein Baustein für Layouts und Seiten des Mandanten; `inhalte` kennt ihn nicht (seine Block-Typen sind `inhalte.*`).
- Seite `/suche` (`ui/seiten.tsx`, öffentlich): liest `q` aus der Adresse, Trefferliste `<ol>` mit Link (nur relative Pfade), Titel, Auszug als Text, Modul als Zeile; Zustände leer, lädt, keine Treffer, Fehler (Meldung und Toast). `api`, `q`, `start` sind Props für Tests.
- CSS `css/suche.css`, nur Tokens; `npm test` prüft per Token-Lint (`ui css`). Keine Navigation im Manifest: der Mandant setzt das Suchfeld selbst.

## DSGVO und Tests
- `export` (Einträge mit `besitzer`), `loeschen` und Hörer `konto.geloescht` löschen sie samt Termen (Cascade).
- `npm test -w module/suche`, DB-Teil mit `KERNEL_TEST_PG` (DB `suche_test` u. a., Rolle `suche`). `quellen.test.ts` nutzt ein Test-Ersatz-Modul `inhalte` (kein Import zwischen Modulen).
