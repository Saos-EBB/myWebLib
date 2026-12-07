# @mylib/kernel

Lädt Module, prüft ihre Abhängigkeiten und startet sie in fester Reihenfolge. Plan: `docs/kernel/README.md`, Handoff `docs/kernel/h01-kernel-basis.md`.

Stand H01 PR 1: nur der Loader.

- `ModuleMeta` (`src/module.ts`): `name` (`^[a-z][a-z0-9_]{1,30}$`, nicht `kernel`/`public`/`pg_catalog`/`information_schema`), `describe` (Pflicht, ein Satz), `requires`, `uses`.
- `resolve(active, found)` (`src/loader.ts`): Reihenfolge nach Kahn, Gleichstand alphabetisch. `after` je Modul = requires plus aktive uses (Grund für den Ablaufplan).
- Startfehler (`ModuleError`): ungültiger, reservierter oder doppelter Name, leeres `describe`, aktiviertes Modul fehlt, unbekannter Name in requires/uses, requires nicht aktiv, Selbstbezug, Zyklus (Meldung nennt nur die Module im Kreis).
- Tests: `npm test -w packages/kernel`.
