# myLib

Bibliothek aus Skeletten und Modulen für Webseiten, Shops und Webapps. Ziel: Kundenseite in einem Durchgang erzeugen, ein Tag Debugging, nach 2–3 Tagen live.
**Überblick in 5 Minuten: [docs/overview.md](docs/overview.md).** Hintergrund und Entscheidungen: [HANDOFF.md](HANDOFF.md). Starten und zurechtfinden: [docs/einstieg.md](docs/einstieg.md), Kernel mit Modulen: [docs/starten.md](docs/starten.md).

## Stufen

Alle Kunden laufen auf dem Kernel (`packages/kernel`) mit Modulen (`module/`) und dem Frontend-Baukasten (`packages/web`). Die Stufe ist die **Auslieferung** in `clients/<slug>/tenant.json`:

| Auslieferung | Inhalt | Beispiel |
|---|---|---|
| `statisch` | Visitenkarte, Seiten aus `inhalte/` als Export, nur Caddy (keine API, keine DB) | `clients/werkraum`, `pizzeria`, `verdealbero` |
| `kernel` | Postgres + Kernel + Caddy: Seiten aus `inhalte/`, dazu Module (Kasse, Kontakt, Newsletter, Shop, Rechnungen, …) | `clients/halde`, `kern`, `zirbn`, `maschenwerk` |
| `app` | Postgres + Kernel + Caddy, nur die App (Konto, Community-Module), kein `inhalte` | `clients/kiez`, `campus-match` |

Die alten Skelette (S2, S3 Shop, S4 Community) und die `client.json` der Kunden sind mit U-loeschen gelöscht; sie stehen in der Git-Geschichte (der Commit vor dem Lösch-Commit: `git log --diff-filter=D -- skeletons`, Einzelheiten in [Status U-loeschen](docs/plan/status/U-loeschen.md)).

## Schnellstart

```bash
npm install
```

```bash
npm test
```

```bash
node bin/mylib.mjs env halde --port 8080
```

```bash
node bin/mylib.mjs up halde
```

```bash
node bin/mylib.mjs smoke halde
```

Seite: http://localhost:8080, Verwaltung: http://localhost:8080/admin (erst `node bin/mylib.mjs admin halde <mail>`, Passwort `ADMIN_PASSWORD` in `clients/halde/.env`).

Neuer Kunde:

```bash
node bin/mylib.mjs new kunde --from halde --port 8081
```

Betrieb mit Domain, TLS und Sicherung: `node bin/mylib.mjs deploy <slug>`, Schritte in [docs/starten.md](docs/starten.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) bei Push und PR auf `main`, Job `lib`: Test-DB aus `packages/betrieb/kernel/postgres.Containerfile`, Typen, Tests, Lizenzen, Export jedes `clients/*/tenant.json` (`bin/ci-kunden.sh`), Smoke-Matrix ohne und mit DB; dazu `audit`. Die CI läuft zurzeit nicht (Actions-Abrechnung), dieselben Befehle laufen lokal; Details in [AGENTS.md](AGENTS.md#prüfen).
