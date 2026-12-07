# K02: Manifest, Loader, tenant.json

Beleg: Nachr. 27 (Manifest), 29–33 (Vertrag, Quelle der Wahrheit), 39 (Pflicht/optional) · wartet auf: `k01`

`defineModul()` mit einem zod-Schema für alle Module. Der Kernel liest Manifeste und `tenant.json`, prüft beide gegeneinander und baut daraus die App. Details: [manifest.md](../manifest.md).

## Inhalt

- Baut auf dem gemergten Loader (#45) und Migrator (#47) auf.
- `ModuleMeta` wird durch das Manifest ersetzt: `requires` → `braucht`, `uses` → `nutzt`, `describe` → `zweck`.
- Namensregel ändert sich: Bindestrich statt Unterstrich (`web-kit`, `mail-eingang`), also `^[a-z][a-z0-9-]{1,30}$`. Schema und DB-Rolle = Name mit `-` → `_`. Dadurch kann es keine Kollision `web-kit`/`web_kit` geben.
- Start bricht ab, wenn: Manifest ungültig, `daten` fehlt, Config des Mandanten passt nicht zum zod-Schema, ein `secret` fehlt, `braucht` nicht aktiv, Event-Name oder Recht ohne Modul-Präfix.
- `tenant.json`: `{ "module": { "<name>": { …config } } }`. Was in keinem der beiden steht, gibt es nicht (Nachr. 33).
- Module importieren einander nicht. Synchron reden sie über Ports (siehe manifest.md, Vorschlag), sonst über Events.

## PR-Schritte

1. zod-Schema `Manifest` + `defineModul` + Tests
2. Loader auf Manifest umstellen (braucht/nutzt, Namensregel)
3. tenant.json lesen + Config/Secrets prüfen
4. Migrationen und Routen aus dem Manifest einhängen
5. Strukturtest: kein Modul importiert ein anderes

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Modul ohne `daten` wird nicht geladen
- Tippfehler in tenant.json fällt beim Start auf
- fehlendes Secret → Startfehler mit Modulname

## Snippets aus Reusable

- [`zod-schema-als-einzige-wahrheit`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entscheidungen/zod-schema-als-einzige-wahrheit)
- [`konfigdatei-beim-start-validieren`](https://github.com/Saos-EBB/Reusable/tree/main/backend/konfiguration/konfigdatei-beim-start-validieren)
- [`feature-gating-module-pro-mandant`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entscheidungen/feature-gating-module-pro-mandant)
- [`migrator-schema-und-rolle-pro-modul`](https://github.com/Saos-EBB/Reusable/tree/main/db/migrationen/migrator-schema-und-rolle-pro-modul)
- [`import-kreise-messen-tarjan`](https://github.com/Saos-EBB/Reusable/tree/main/tools/pruefskripte/import-kreise-messen-tarjan)
