# H01 Kernel-Basis

**Ziel:** `packages/kernel` (TypeScript, NestJS 11) lädt Module aus einer Liste, prüft ihre Abhängigkeiten, gibt jedem ein eigenes Schema mit eigener DB-Rolle und startet sie in fester Reihenfolge. Noch kein Skelett wird umgestellt.

**Wartet auf:** nichts. **Thread:** Kernel.

## Vertrag eines Moduls (`packages/kernel/src/module.ts`)

```ts
export interface KernelModule {
  name: string;                 // ^[a-z][a-z0-9_]{1,30}$, wird Schema, Rolle, Ordner
  describe: string;             // ein Satz, was das Modul tut (für H02)
  requires?: string[];          // Pflicht, startet vorher
  uses?: string[];              // optional, startet vorher wenn aktiv
  dbPorts?: string[];           // eigene SQL-Funktionen/Views für andere, z. B. "auth.role_of(uuid)"
  dbUses?: string[];            // fremde Ports aus requires/uses
  migrations?: string;          // Ordner mit 001.sql, 002.sql, …
  nest(ctx: ModuleContext): DynamicModule;
}
```
Vorbild: yb-java `kernel/.../module/Module.java:9-41`.

## PR 1: Loader
- `resolve(active: string[], found: KernelModule[])`: Namensregel, Duplikate, unbekannte Namen (auch in `uses`), fehlende `requires` sind Fehler mit klarer Meldung. Kahn mit alphabetischem Gleichstand. Bei Zyklus nur die Module im Zyklus nennen.
- Tests (node:test): Reihenfolge, Gleichstand, Zyklus aa↔bb mit cc dahinter meldet nur „aa, bb“, `uses` inaktiv wird ignoriert.
- Vorbild: yb-java `ModuleLoader.java`, `ModuleLoaderTest.java`. Snippet: Reusable `architektur/entwurfsmuster/plugin-module-serviceloader-toposort`.

## PR 2: DB und Migrator
- Rollen: `mylib_migrator` (Eigentümer aller Tabellen), `mylib_kernel`, je Modul eine LOGIN-Rolle mit dem Modulnamen ohne Vererbung (so schreiben Migrationen `GRANT … TO <modul>`; deshalb eine Postgres-Instanz pro Kunde, wie heute in den Compose-Stacks). Passwörter der Modulrollen per HMAC aus `KERNEL_DB_MODULE_SECRET` (min. 32 Zeichen). Init-Skript `packages/kernel/db/init.sql` (psql) für Compose und CI.
- Migrator: pro Modul `migrations/NNN.sql` bis zur ersten Lücke, erste Zeile `-- Beschreibung`, eine tx pro Datei mit `SET LOCAL search_path = <modul>`, SHA-256 in `kernel.migrations` gespeichert, geänderte Datei = Startfehler, `pg_advisory_lock` (Sitzung, weil eine tx pro Datei).
- Ports: `dbPorts` müssen `SECURITY DEFINER` mit festem `search_path` sein, kein EXECUTE für PUBLIC. Der Kernel vergibt `GRANT EXECUTE` laut `dbUses` beim Start und nimmt entfallene zurück.
- `ctx.db.tx(userId, fn)`: Pool je Modul, setzt `app.user_id` per `SET LOCAL`.
- Tests gegen Postgres 16 (wie CI-Service): zweiter Lauf ändert nichts, Modul A bekommt 42501 auf Tabelle von B, geänderte Datei bricht ab, Port-Grant wirkt und wird entzogen.
- Vorbild: yb-java `Migrator.java`, `ModulePasswords.java`. Snippet: Reusable `db/migrationen/migrator-schema-und-rolle-pro-modul`.

## PR 3: Kontext und Host
- `ModuleContext`: `config` (Block `config.<modul>` aus client.json), `db`, `mail` (`@mylib/mail`), `events` (`emit` in der tx, `later` als Job), `jobs` (Postgres-basiert, Bibliothek beim Bau wählen und Version prüfen, Vorbild yb-java `TxDataSource`/`Jobs`: Job in derselben tx einplanen), `settings`, `crypto`, `storage` (lokal), `gdpr(hook)`, `provide/port/optionalPort` für Code-Ports.
- `bootstrap({ prefix, modules, client })`: löst auf, migriert, baut `AppModule` aus den `nest(ctx)`-Modulen, setzt `prefix`, `GET <prefix>/health` mit `{status, modules}`.
- Architektur-Test: kein `modules/*/package.json` hängt von einem anderen `modules/*` ab. Typen, die Module teilen, liegen in `packages/ports`.
- Workspaces: `modules/*` und `packages/ports` in die Root-`package.json`, CI-Job „kernel“ mit Postgres-Service.
- Beispielmodul `modules/demo` (Route, Job, Event) als Vorlage.

## Akzeptanz
`npm run typecheck && npm test` grün, CI-Job kernel grün, `packages/kernel/AGENTS.md` beschreibt Modul anlegen, Migrationen, Ports, Events.

## Nicht bauen
Umstellung eines Skeletts, S3-Storage, Admin-UI.
