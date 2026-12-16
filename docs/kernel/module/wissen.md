# Modul `wissen`

Gruppe: Arbeit und Automatisierung · Plan A6 · Status live

Fragen über eigene Dokumente: Texte und PDFs werden in Chunks geteilt, lokal eingebettet und gesucht (Vektor plus Volltext). Ein lokales Sprachmodell formuliert die Antwort nur aus den Treffern und nennt die Quellen. Umsetzung und Details: `module/wissen/AGENTS.md`.

## Abhängigkeiten

- braucht: `upload` (Event `upload.hochgeladen`, Port `lesen`)
- Kernel-Dienste: `ctx.db`, `ctx.jobs`, `llmEmbed`, `llmStructured` (Ollama)
- Pakete: `pdfjs-dist` 6.5.438 (Apache-2.0)
- Modelle (lokal über Ollama): `bge-m3` (Embedding, MIT), `qwen2.5vl:7b` (Antwort, Apache-2.0)

## Bringt mit

**Routen**
- POST /api/wissen/dokumente?titel=&freigabe= (`wissen.hochladen`, Körper `text/plain` oder `text/markdown`, höchstens `maxTextBytes`)
- GET /api/wissen/einstellungen (`wissen.hochladen`, nur für die UI) → `{ formular, maxTextBytes }`
- GET /api/wissen/dokumente, DELETE /api/wissen/dokumente/:id (`wissen.fragen`; Löschen nur Besitzer oder `wissen.alle`)
- POST /api/wissen/frage `{ frage }` (`wissen.fragen`, höchstens 30 je Minute und Adresse) → `{ antwort, quellen: [{ dokumentId, titel, chunkNr, auszug }] }`

**Tabellen** (Schema `wissen`): dokument (id, titel, besitzer, freigabe, quelle, upload_id, status), chunk (id, dokument_id, nr, text, embedding vector(1024), tsv)

**Rechte:** `wissen.hochladen`, `wissen.fragen`, `wissen.alle` (sieht auch private Dokumente anderer)

**Config (zod):** `formular` (Pflicht), `embedModell` (`bge-m3`), `chatModell` (`qwen2.5vl:7b`), `ollamaUrl`, `chunkZeichen` 800, `ueberlappung` 100, `topK` 8, `minAehnlichkeit` 0,5, `maxChunks` 2000 (mehr Chunks → Dokument `fehler`), `maxTextBytes` 1 MB

**Sichtbarkeit:** eigenes Dokument, `freigabe = true` oder Recht `wissen.alle`. Der Filter steht im SQL vor Vektor- und Volltextsuche; nicht sichtbare Chunks erreichen nie das Sprachmodell. Die Vektorsuche läuft mit `hnsw.iterative_scan = relaxed_order` (pgvector ≥ 0.8), damit der Filter nicht zu weniger als `topK` Treffern führt.

## Betrieb: Postgres mit pgvector

Ist `wissen` gebucht, braucht die Instanz Postgres mit pgvector (Image `pgvector/pgvector:1.0.0-pg16-trixie`, PG 16.16, pgvector unter der PostgreSQL License). pgvector ist nicht „trusted“, `CREATE EXTENSION vector` darf nur ein Superuser. Darum liegt es in `module/wissen/sql/superuser.sql` und läuft **einmalig als Superuser** nach `db/init.sql`, nicht über den Migrator:

```
psql -v ON_ERROR_STOP=1 -d <db> -f module/wissen/sql/superuser.sql
```

Die Migration `001.sql` prüft nur, dass `vector` da ist, sonst bricht sie ab mit „Extension vector fehlt: sql/superuser.sql als Superuser ausführen“. Es gibt kein Einrichtungsskript, das das automatisch tut. In den Tests führt `testDb` die Datei aus.

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| dokument | besitzer, titel | Fragen über eigene Dokumente | bis Löschung |
| chunk | text (Inhalt der Dokumente) | Suche | bis Löschung |

DSGVO: Export und Löschen je Besitzer (Chunks fallen per Kaskade). Die hochgeladene Datei selbst löscht `upload`.

## Events

Hört: `upload.hochgeladen` (nur das Config-Formular) · Sendet: –

## Offen

- Kein Wiederholen nach drei Fehlschlägen bei Ollama-Ausfall: das Dokument bleibt auf `neu`.
- Nur PDFs mit Textebene (Scans brauchen ein Bildmodell), keine Office-Formate.
- `minAehnlichkeit` 0,5 ist ein technischer Standard, nicht gemessen; `bedarf.modelle` nicht gemessen (braucht echtes Ollama).
- UI: Seiten `/wissen` und `/wissen/dokumente` (`module/wissen/ui`). Keine Freigabe-Änderung nach dem Anlegen, keine Detailansicht, kein Polling.
