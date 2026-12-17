# Einstieg: starten und zurechtfinden

Kurzer Spickzettel. Details stehen in den verlinkten `AGENTS.md`.

## 1. Was ist das hier?

Eine Bibliothek, um Kundenseiten günstig zu bauen: ein **Kernel** (`packages/kernel`) mit **Modulen** (`module/`), ein Frontend-Baukasten (`packages/web`) und **Kunden** (nur Daten, `clients/<slug>/`). Ein Kunde wählt in `tenant.json` seine Auslieferung (`statisch`, `kernel`, `app`) und seine Module, `mylib` startet dafür den Stack. Die alten Skelette (`skeletons/`) und die `client.json` sind mit U-loeschen gelöscht.

| Auslieferung | Was | Beispiel-Kunden |
|---|---|---|
| `statisch` | Visitenkarte: Seiten aus `inhalte/`, nur Caddy | `werkraum`, `pizzeria`, `verdealbero` |
| `kernel` | Seiten + Module (Kasse, Kontakt, Newsletter, Shop, Rechnungen), Postgres | `halde`, `kern`, `zirbn`, `maschenwerk` |
| `app` | nur die App (Konto, Community-Module), Postgres | `kiez`, `campus-match` |

**Goldene Regel:** Für einen Kunden nur `clients/<slug>/` ändern. Was in Kernel, Modulen oder `packages/web` fehlt, wird allgemein eingebaut, nie für einen einzelnen Kunden.

## 2. Starten

Einmal nach dem Klonen:

```bash
npm install
npm test            # baut packages/ und lässt alle Tests laufen
npm run typecheck
```

Jeder Kunde braucht zuerst eine `.env`. Sie ist nicht im Git, bei `kernel`/`app` stehen frisch erzeugte Geheimnisse drin. Ein Port pro Kunde, damit mehrere gleichzeitig laufen können:

```bash
node bin/mylib.mjs env halde --port 8080
```

Dann:

```bash
node bin/mylib.mjs up halde      # Stack bauen und starten, wartet bis alles gesund ist (MYLIB_DOCKER=podman möglich)
node bin/mylib.mjs smoke halde   # Smoke-Test gegen den laufenden Stack
node bin/mylib.mjs logs halde    # Logs mitlesen
node bin/mylib.mjs down halde    # stoppen (Daten in den Volumes bleiben)
```

Danach im Browser `http://localhost:<port>` öffnen.

| Auslieferung | Besonderheit nach `up` |
|---|---|
| `statisch` | nichts weiter. Verwaltung, Sicherung und API gibt es nicht. |
| `kernel`, `app` | `mylib admin <slug> <mail>` legt den Owner an (`/api/konto/setup` verlangt `SETUP_TOKEN` aus der `.env`, `mylib admin` schickt ihn mit), Login unter `/konto/anmelden`, Verwaltung unter `/admin`. Zahlungen laufen lokal über die Testkasse. Ohne SMTP-Zugang laufen Mails im Trockenlauf, lokal fängt Mailpit sie ab. |

Alle Befehle (die Liste steht auch oben in `bin/mylib.mjs`):

```
new <slug> --from <vorlage> --port <p>   neuen Kunden aus einer Vorlage anlegen (inkl. .env)
env <slug> --port <p>                    nur .env anlegen
check <slug>                             tenant.json und Export prüfen
up | down | logs | smoke <slug>          lokaler Stack
deploy <slug>                            Betrieb mit Domain, Caddy (TLS) und nächtlicher Sicherung
backup <slug>                            sofort sichern
admin <slug> <mail>                      ersten Owner anlegen (kernel, app)
```

Ohne Docker entwickeln: `npm run smoke` und `bin/kernel-start.mjs --tenant <slug>` (Kernel gegen eine Test-Postgres, siehe [starten.md](starten.md)).

## 3. Wo liegt was?

```
bin/mylib.mjs          die CLI (Weiterleitung an bin/mylib-kernel.mjs: new, env, check, up, down, deploy, smoke, admin)
bin/kernel-export.mjs  Export eines Kunden (HTML, App-Hülle, Caddyfile) aus tenant.json
packages/
  kernel/              Kernel: Mandant, Konto, Module laden, Host, Smoke
  web/                 Frontend-Baukasten (f01/f02), App-Hülle, Bühne (3D)
  betrieb/             Stack-Dateien, Sicherung, Monitoring
  core/, mail/         Reste der alten Skelette (Kandidaten zum Löschen, siehe docs/plan/status/U-loeschen.md); payment/ Zahlungs-Schnittstelle
module/<name>/         Module mit Manifest (inhalte, katalog, bestellung, …), je eine AGENTS.md
clients/<slug>/        ein Kunde: tenant.json, inhalte/, rechtstexte/, public/, Logo; je nach Kunde scene.ts, package.json; .env (nicht im Git)
seed/quellen/          kopierte Demo-Seeds (YourBrand), Grundlage für ein späteres Seed-Konzept, nicht lauffähig
docs/                  build-log.md (was wann gebaut wurde und warum), dieser Zettel
.github/workflows/ci.yml   CI: Typen, Tests mit echter Datenbank, Lizenzen, Export und Smoke aller Kunden
```

Wenn du einen Kunden verstehen willst, lies in dieser Reihenfolge: `clients/<slug>/tenant.json` (Marke, Theme, Module), `inhalte/start.json` (Blöcke der Startseite), dann die `AGENTS.md` der genannten Module.

## 4. Typische Aufgaben

| Ich will … | Dann … |
|---|---|
| einen neuen Kunden | `mylib new <slug> --from <ähnlicher Kunde> --port <frei>`, dann dessen Dateien anpassen. Abläufe je Stufe: [AGENTS.md](../AGENTS.md) |
| Texte oder Farben ändern | `inhalte/*.json` (Seiten), `rechtstexte/*.json`, `tenant.json` (Theme, Marke) |
| die 3D-Szene ändern | `clients/<slug>/scene.ts`, Schnittstelle in `packages/web/src/buehne/buehne.ts` |
| ein neues Feld in der tenant.json | im Manifest des Moduls (`config`-Schema) oder im Kernel, mit Test; Vertrag in [docs/kernel/manifest.md](kernel/manifest.md) |
| prüfen, ob alles noch geht | `npm test`, `npm run typecheck`, `mylib up` + `mylib smoke` für einen Kunden je betroffener Stufe |
| nachlesen, warum etwas so ist | `docs/build-log.md`, [HANDOFF.md](../HANDOFF.md) (Hintergrund und Entscheidungen), `git log` |

## 5. Stolpersteine

- Ohne `.env` startet nichts. Nach einem frischen Klon also zuerst `mylib env`.
- `mylib down` löscht keine Daten. Ganz frisch geht es mit `docker volume rm <slug>_…` (vorher `docker volume ls` ansehen).
- `.env`, `clients/*/backups/` und Secrets nie committen.
- Die CI baut keinen echten Stack je Kunde (nur Export und Smoke). Nach Änderungen am Stack von Hand `up`, `admin` und `smoke` laufen lassen.
- Quell-Repos (kevdev-casual, shop00, YourBrand) nie ändern, nur daraus kopieren.
