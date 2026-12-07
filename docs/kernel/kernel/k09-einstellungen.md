# K09: Systemeinstellungen

Beleg: Nachr. 41 (#23) · wartet auf: `k02`, `k05`

Einstellungen, die der Owner zur Laufzeit ändert, getrennt von `tenant.json` (die bleibt bei dir).

## Inhalt

- Schreiben nur per Whitelist aus den Manifest-`config`-Schemas (Felder mit `laufzeit: true`).
- Quelle: `skeletons/s3-shop/backend/src/modules/core/system-settings`, `skeletons/s4-community/backend/src/modules/core/system-settings`.

## PR-Schritte

1. Tabelle + API + Whitelist
2. Admin-Seite

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Feld außerhalb der Whitelist → 400

## Snippets aus Reusable

- [`config-schreiben-per-whitelist`](https://github.com/Saos-EBB/Reusable/tree/main/backend/konfiguration/config-schreiben-per-whitelist)
