# @mylib/kernel

Lädt Module, prüft ihre Abhängigkeiten, migriert ihre Schemas und startet sie in fester Reihenfolge. Plan: `docs/kernel/README.md`, nächster Handoff `docs/kernel/kernel/k02-manifest-loader.md`.

Stand: Loader, Migrator, DB-Zugang pro Modul. Host auf node:http (k01) und Manifest (k02) folgen.

## Loader (`src/loader.ts`)
- `ModuleMeta`: `name` (`^[a-z][a-z0-9_]{1,30}$`, nicht reserviert: `kernel`, `public`, `information_schema`, `postgres`, `mylib_*`-Rollen, alles mit `pg_`), `describe` (Pflicht), `requires`, `uses`.
- `resolve(active, found)`: Kahn, Gleichstand alphabetisch, `after` = requires + aktive uses. Fehler als `ModuleError`.

## DB (`src/db/`, `db/`)
- `db/init.sql` einmal als Superuser in der leeren DB: Rollen `mylib_migrator` (CREATEROLE, Eigentümer der DB) und `mylib_kernel`, `public` für niemanden.
- Eine Postgres-Instanz pro Kunde: Modul-Rollen heißen wie das Modul.
- `migrate({ url, moduleSecret, modules })` als `mylib_migrator`: erst `db/kernel/NNN.sql`, dann je Modul Rolle (`LOGIN NOINHERIT`, Passwort = HMAC aus `KERNEL_DB_MODULE_SECRET`, min. 32 Zeichen, bei jedem Start neu gesetzt), Schema, `migrations/NNN.sql` bis zur ersten Lücke.
- Migrationen: erste Zeile `-- Beschreibung`, eine tx pro Datei, `search_path` = Modul-Schema, Tabellen gehören `mylib_migrator`. **Rechte vergibt die Migration selbst** (`GRANT SELECT, INSERT ON x TO <modul>`), sonst hat das Modul keine. Eine angewendete Datei nie ändern (Checksumme), neue Datei anlegen.
- `new ModuleDb({ url, module, moduleSecret })`: Pool als Modul-Rolle. `tx(userId, c => …)` setzt `app.user_id`, lesbar über `kernel.current_user_id()`.

## Grenzen (bewusst)
- Migrationen laufen als `mylib_migrator` mit CREATEROLE: eine Migration könnte Rollen anlegen. Sie werden reviewt wie Code.
- Eine Migration darf kein `COMMIT`/`BEGIN` enthalten (sie liefe aus ihrer tx heraus), geprüft wird das nicht.
- `ALTER ROLE … PASSWORD` steht im Server-Log, wenn `log_statement` auf `ddl` oder `all` steht. In Produktion auf `none` lassen.
- `app.user_id` sagt, für wen ein Modul handelt, beweist es aber nicht: jede Modul-Rolle kann `set_config` aufrufen. Autorisierung bleibt Sache der Module.
- `.sql` mit LF einchecken (`.gitattributes`), sonst ändert sich die Checksumme.

## Tests
`npm test -w packages/kernel`. Die DB-Tests brauchen `KERNEL_TEST_PG` (Superuser-URL, z. B. `postgres://postgres:pw@localhost:5432/postgres`), sonst werden sie übersprungen. Sie legen die DB `kernel_migrator_test` und die Rollen `mylib_*`, `shop`, `blog`, `evil` an und räumen sie wieder ab: nicht gegen eine Instanz laufen lassen, die diese Namen nutzt.
