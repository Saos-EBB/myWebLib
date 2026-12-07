# K14: Smoke-Runner und Strukturtests

Beleg: Nachr. 27 (smoke im Manifest, rot = Deploy fehlgeschlagen), Nachr. 23 Regel 3 · wartet auf: `k02`

Jedes Modul liefert `smoke`. Der Kernel führt alle aus. CI testet gegen alle echten `tenant.json` (umbau-konzept CI-Matrix).

## Inhalt

- `npm run smoke -- --tenant <slug>` gegen laufenden Stack.
- Strukturtests: jede Route braucht Recht/öffentlich, FK braucht Index, kein Modul-Import über Modulgrenzen.
- Quelle: `webLab/smoke`.

## PR-Schritte

1. Smoke-Runner
2. Strukturtests
3. CI-Matrix über clients/* ✓ `bin/smoke-matrix.sh` (Job `kernel`); greift ab der ersten Kernel-`tenant.json` (u01–u04)

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- roter Smoke → Exit 1

## Snippets aus Reusable

- [`smoke-test-gegen-laufenden-stack`](https://github.com/Saos-EBB/Reusable/tree/main/testing/integration/smoke-test-gegen-laufenden-stack)
- [`test-fk-braucht-index`](https://github.com/Saos-EBB/Reusable/tree/main/testing/strukturtests/test-fk-braucht-index)
- [`integrationstest-gegen-echtes-postgres`](https://github.com/Saos-EBB/Reusable/tree/main/testing/integration/integrationstest-gegen-echtes-postgres)
- [`sicherheits-regressionstest-im-repo`](https://github.com/Saos-EBB/Reusable/tree/main/testing/strukturtests/sicherheits-regressionstest-im-repo)
