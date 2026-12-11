# @mylib/modul-wissen

Fragen über eigene Dokumente (A6). Handoff: `docs/kernel/module/wissen.md`. Status `in-arbeit`, `bedarf` nicht gemessen. `braucht: ["upload"]`; die Datei kommt nur über den Port `upload.lesen`. Keine Spalte `mandant` (Trennung pro Instanz).

- Config (`tenant.module.wissen`): `formular` (Pflicht), `embedModell` (`bge-m3`), `chatModell` (`qwen2.5vl:7b`), `ollamaUrl` (sonst `OLLAMA_URL`), `chunkZeichen` 800, `ueberlappung` 100 (kleiner als `chunkZeichen`), `topK` 8, `minAehnlichkeit` 0,5, `maxChunks` 2000, `maxTextBytes` 1 MB.
- Ingest: Text per `POST /api/wissen/dokumente` (Chunks entstehen in der Anfrage, Embeddings im Job `verarbeiten`), PDF per Event `upload.hochgeladen` (Formular aus der Config; Job liest die Datei, `src/pdf.ts` ist eine gekürzte Kopie von `module/belege/src/pdf.ts`). Job idempotent. Embedding mit anderer Dimension als 1024 → `fehler`. `freigabe` ist anfangs false.
- Chunks (`src/chunks.ts`): Absätze, zusammengepackt bis `chunkZeichen`, jeder Chunk beginnt mit den letzten `ueberlappung` Zeichen des vorigen.
- Suche: Rechte-Filter (`besitzer = Nutzer OR freigabe OR wissen.alle`, nur Status `fertig`) in beiden Teilabfragen; Vektor (Kosinus ≥ `minAehnlichkeit`) und Volltext (`german`, Begriffe der Frage mit ODER; Nummern wie `RE-2025-0042` werden wie im Dokument zerlegt und treffen), Reciprocal Rank Fusion mit k = 60, dann `topK`.
- Antwort: kein Treffer → feste Antwort ohne LLM-Aufruf. Sonst `llmStructured` nur mit den Treffern, Text zwischen Markern als Daten; Quellen, die nicht unter den Treffern sind, werden verworfen.
- pgvector: Typ und Operatoren liegen in `public`; Abfragen setzen `search_path = wissen, public`, Parameter als Textliteral `$n::public.vector`. `sql/superuser.sql` (nur `CREATE EXTENSION`) läuft als Superuser, nicht über den Migrator (siehe `packages/kernel/AGENTS.md`).
- Tests: `npm test -w module/wissen` mit `KERNEL_TEST_PG` auf Postgres mit pgvector (DB `wissen_test`); Ollama ist ein Fake-Server.
