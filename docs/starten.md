# Kernel starten und Module wählen

Stand 07.12.2026, alle Befehle in der Sandbox ausprobiert (Node 26.14.0, PostgreSQL 16). Die alten Stacks S1–S4 (`bin/mylib.mjs up <slug>`) stehen in [einstieg.md](einstieg.md).

## Kurz

1. Einmal bauen.
2. Leere Postgres-DB mit `init.sql` anlegen.
3. Umgebung setzen.
4. `node bin/kernel-start.mjs --tenant <datei>`. Welche Module laufen, steht nur in der `tenant.json` unter `"module"`.

## 1. Bauen

```sh
npm ci
npm run build:packages
for d in module/*/; do npm run build -w "$d"; done
```

`bin/kernel-module.mjs` sammelt alle `module/*/dist` und bricht ab, wenn eins nicht gebaut ist.

## 2. Datenbank (einmal je Kunde)

Eigene Postgres-Instanz pro Kunde, weil Modul-Rollen instanzweit heißen wie das Modul. Als Superuser:

```sh
createdb mylib_dev
psql -v ON_ERROR_STOP=1 -v migrator_pw=mig -v kernel_pw=ker -d mylib_dev -f packages/kernel/db/init.sql
```

Tabellen, Schemas und Modul-Rollen legt der Kernel beim Start selbst an (Migrationen).

## 3. Umgebung

```sh
export KERNEL_MIGRATOR_URL=postgres://mylib_migrator:mig@localhost:5432/mylib_dev
export KERNEL_URL=postgres://mylib_kernel:ker@localhost:5432/mylib_dev
export KERNEL_MODUL_URL=postgres://localhost:5432/mylib_dev      # ohne Benutzer: jedes Modul meldet sich als eigene Rolle an
export KERNEL_DB_MODULE_SECRET=$(openssl rand -hex 32)          # min. 32 Zeichen; bleibt pro Kunde gleich
export SETUP_TOKEN=geheim                                       # für den ersten Owner
export KERNEL_ALTCHA_SCHLUESSEL=$(openssl rand -hex 32)         # Pflicht, sobald kontakt, newsletter oder support aktiv ist
export NODE_ENV=development                                     # nur nötig für zahlung mit "anbieter": "fake"
```

Optional: `KERNEL_PORT` (Standard 8790), `KERNEL_ORIGINS` (Komma-Liste der Seiten, von denen der Browser schreiben darf), `KERNEL_SMTP_HOST` (sonst werden Mails nur geloggt).

## 4. Starten

```sh
node bin/kernel-start.mjs --tenant docs/kernel/beispiele/halde.json
# → Kernel läuft auf http://127.0.0.1:8790 mit: konto, dsgvo, inhalte, kontakt, medien, newsletter, web-kit, zahlung
```

- `--tenant <slug>` heißt `clients/<slug>/tenant.json`, sonst Pfad zur Datei. Die heutigen `clients/kiez|campus-match/tenant.json` sind noch das alte S4-Format (`modules`) und starten nicht.
- `--ohne-db` startet ohne Postgres (nur Config prüfen, Ablaufplan, UI-Liste).
- Stoppen mit Strg+C. Neustart auf derselben DB ist normal, Migrationen laufen nur einmal.
- Startet ein Modul nicht, listet der Kernel alle Fehler und beendet sich mit Exit 2, z. B. `tenant.json module.kontakt: empfaenger: … expected string`.

## Module wählen

Nur die `tenant.json` entscheidet. `konto` und `dsgvo` laufen immer, alle anderen nur, wenn sie unter `"module"` stehen:

```json
{ "module": { "inhalte": {}, "medien": {}, "kontakt": { "empfaenger": "kontakt@example.org" } } }
```

Pflicht-Config der vorhandenen Module (alle anderen gehen mit `{}`):

| Modul | Pflicht |
|---|---|
| `kontakt` | `empfaenger` (Mail) |
| `newsletter` | `basisUrl` |
| `rechnungen` | `firma: { name, adresse }` |
| `zahlung` | `anbieter`: `"fake"` (nur mit `NODE_ENV=development`/`test`) oder `"stripe"` (dann `erfolgUrl`, `abbruchUrl`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) |

Vorhanden sind (Stand 2026-12-16, `module/`): automation, belege, benachrichtigungen, bestellung, bewertungen, board, chat, guthaben, inhalte, kalender, katalog, kontakt, llm, matching, medien, mitglieder, moderation, newsletter, orgs, orte, profil, rechnungen, spiele, studio, suche, support, termine, upload, virenscan, web-kit, wissen, zahlung. Welche `live` sind, steht in `katalog.json`.

## Die vier Beispiel-Kernels

Aus [kernel/beispiele.md](kernel/beispiele.md), gekürzt auf die Module, die es schon gibt. Alle vier gestartet, Owner angelegt, `POST /api/kernel/smoke` grün.

| Datei | aktiv | fehlt noch |
|---|---|---|
| [beispiele/halde.json](kernel/beispiele/halde.json) | inhalte, web-kit, kontakt, newsletter, medien, zahlung | katalog, bestellung |
| [beispiele/maschenwerk.json](kernel/beispiele/maschenwerk.json) | dazu rechnungen, suche | katalog, bestellung, reklamation, bewertungen, studio |
| [beispiele/kiez.json](kernel/beispiele/kiez.json) | inhalte, web-kit, medien, profil, benachrichtigungen, moderation, support | chat, matching, board, orgs, orte |
| [beispiele/werkstatt.json](kernel/beispiele/werkstatt.json) | inhalte, web-kit, kontakt, medien, llm, kalender, rechnungen | automation, mail-eingang, auftraege, studio |

Ein anderes Beispiel auf derselben DB starten geht (neue Module werden dazu migriert). Ganz frisch: DB löschen, Rollen `mylib_*` und die Modul-Rollen löschen, Schritt 2 wiederholen.

## Erster Owner und Prüfen

```sh
curl -X POST localhost:8790/api/konto/setup -H 'content-type: application/json' -H "x-setup-token: $SETUP_TOKEN" \
  -d '{"email":"owner@example.org","passwort":"ein-langes-passwort-123"}' -c cookies.txt
curl -b cookies.txt localhost:8790/api/konto/ich           # Rechte des Owners
curl -b cookies.txt -X POST localhost:8790/api/kernel/smoke # 200 = alle Module grün
curl localhost:8790/api/kernel/ui                          # aktive Module
```

Später anmelden: `POST /api/konto/anmelden` mit `{ email, passwort }`.

## Frontend

Es gibt noch keine echte App, nur die Demo in `packages/web/demo`:

```sh
npm run build -w packages/web && npm run demo:build -w packages/web
cd packages/web && node ../../node_modules/vite/bin/vite.js preview -c demo/vite.config.ts --port 4790
```

Vite leitet `/api` an `127.0.0.1:$KERNEL_PORT` weiter. Mit dem echten Kernel dahinter laufen die Kernel-Admin-Seiten (`/admin/kernel/ablaufplan`, `…/einstellungen`, `…/audit`), geprüft mit Chromium. Ohne echten Kernel: `node packages/web/demo/server.ts` (Demo-Module blog/design/shop, Login per Cookie `demo=chef`).

## Was fehlt

- ~~Keine echte Frontend-App, keine Login-Seite~~ (seit U-s2): `packages/web/src/app.tsx` (`starteApp`) und `konto.tsx` (`/konto/anmelden`). `bin/kernel-export.mjs` erzeugt bei `auslieferung: "kernel"` die App-Hülle `app.html`, Caddy liefert sie für `/bestellung/*`, `/konto/*`, `/zahlung/*`, `/admin*`. Die Demo unter `packages/web/demo` bleibt ein Beispiel.
- ~~Kein Compose/Caddy für den Kernel~~ (seit U-s1 vorhanden): `packages/betrieb/kernel/` (Compose, Caddy, Dockerfile), `kernel-start.mjs --host 0.0.0.0` im Container, CLI `mylib up|smoke|deploy|admin <slug>` für Kunden mit `tenant.json` (`module`). Noch ohne SPA-App, ohne DB-Sicherung und ohne Rechtstexte in der DB.

## Kunden mit Kernel (U-s1)
`node bin/mylib.mjs new <slug> --from pizzeria --port 8080`, `mylib check|up|smoke <slug>`; Static Export allein: `node bin/kernel-export.mjs --tenant <slug> --aus <ordner> [--url https://…]`. Ablauf in `AGENTS.md` (Abschnitt Kernel).

## S2-Kunden auf dem Kernel (U-s2)
halde, kern und zirbn sind Kernel-Kunden: `clients/<slug>/tenant.json` (Module, Theme, Rahmen), `inhalte/start.json`, `rechtstexte/*.json`, `scene.ts` (3D-Szene, Kunden-Code), `package.json` (Schriften, three). Katalog (Produkte, Optionen, Varianten, Pfand) liegt in der DB: `node bin/s2-umstellen.mjs daten <slug> --url <url> --steuersatz <n>` überträgt ihn aus `client.json` (nur Migration, idempotent); danach pflegt die Inhaberin ihn unter `/admin/katalog`. Ohne Steuersätze (Saos) bleibt die Kasse „nicht eingerichtet“. Lokal ohne Docker: `bin/s2-browser.mjs` (Kernel, Export, Browser, siehe Dateikopf).
