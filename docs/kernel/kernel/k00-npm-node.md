# K00: npm-Sicherheit und Node 26

Beleg: umbau-konzept „npm-Sicherheit“, Nachr. 23 Regel 2 (Node 26 LTS) · wartet auf: –

Sofortmaßnahmen, bevor neuer Code dazukommt.

## Inhalt

- `.npmrc` mit `ignore-scripts=true` im Repo-Root (heute fehlt die Datei). Danach `npm ci` und der Bild-Upload-Smoke-Test, weil sharp sein Binary per Script holt.
- Nur `npm ci` in CI und Dockerfiles.
- CI-Audit bricht heute nur bei `critical` (`.github/workflows/ci.yml`, Job `audit`). Ziel laut Konzept: `npm audit --omit=dev` blockiert.
- `engines.node` = `>=26` für `packages/kernel` und alle Module, CI auf Node 26.
- Täglicher `/sec`-Lauf meldet Node-Security-Releases als Pflicht-Update (Nachr. 23).

## PR-Schritte

1. `.npmrc` + CI auf `npm ci`
2. Node 26 in CI und Dockerfiles, `engines`
3. Audit-Schwelle anheben, offene ws-Lücke über socket.io-client prüfen

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- CI grün auf Node 26
- `npm ci` ohne Scripts, sharp-Smoke grün

## Snippets aus Reusable

–
