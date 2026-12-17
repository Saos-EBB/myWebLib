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

- `--tenant <slug>` heißt `clients/<slug>/tenant.json`, sonst Pfad zur Datei. `clients/kiez` und `clients/campus-match` sind seit U-s4 Kernel-Kunden (siehe „S4-Kunden: App und Datenumzug“).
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

Es gibt eine App für Kernel-Kunden: `packages/web/app/` (Vite + React). Sie lädt die Seiten, Admin-Seiten, Blöcke und Layouts aller aktiven Module (`module/*/ui`, Liste aus `GET /api/kernel/ui`), dazu die festen Konto-Seiten (`/konto/anmelden`, `/konto/registrieren`, `/konto/daten`, `/admin/konto/…`) und die Kernel-Admin-Seiten. Der Mandant kommt nur über `MYLIB_TENANT=<slug>`: Marke aus `clients/<slug>/tenant.json`, Logo und Favicon aus `clients/<slug>/logo.svg` und `favicon.png`. UI und CSS inaktiver Module kommen leer ins Bundle.

```sh
MYLIB_TENANT=kiez npm run app:build -w packages/web        # Ausgabe packages/web/app/dist/kiez
cd packages/web && MYLIB_TENANT=kiez node ../../node_modules/vite/bin/vite.js preview -c app/vite.config.ts --port 4801
```

Vite leitet `/api`, `/medien` und `/dsgvo` an `127.0.0.1:$KERNEL_PORT` weiter; im Betrieb macht das Caddy. Der Kernel schreibt nur von Seiten, die in `KERNEL_ORIGINS` stehen (z. B. `http://localhost:4801`). Zusätzlich gibt es die Demo in `packages/web/demo` (Blog/Design/Shop-Beispielmodule, `npm run demo:build -w packages/web`).

## S4-Kunden: kiez und campus-match auf dem Kernel (U-s4)

`clients/kiez` und `clients/campus-match` laufen nur noch über Kernel + Module. Start wie oben (`node bin/kernel-start.mjs --tenant kiez`), Postgres mit PostGIS (Modul `orte`: `module/orte/sql/superuser.sql` einmal als Superuser) und `KERNEL_ALTCHA_SCHLUESSEL` (Modul `support`). Die Medien liegen unter `clients/<slug>/daten/medien` (nicht im Git). Ersten Owner anlegen wie oben; neue Mitglieder registrieren sich selbst (`konto.registrierung`) und bekommen die Rolle `mitglied` (`standardRollen`), die der Owner unter `/admin/konto/rollen` mit Rechten füllt (z. B. `medien.hochladen`).

Module: beide `konto, profil, medien, benachrichtigungen, moderation, support, chat, orte`; kiez dazu `board`, campus-match dazu `matching`. Die Ortsdaten (`orte.datenquelle`) bleiben `null`, bis Saos die Quelle festlegt; ohne sie finden Umkreisfilter keinen Ort.

**Datenumzug** (alte YourBrand-Datenbank → Module): `node bin/umzug-s4.mjs --tenant kiez --von <alte-DB-URL> [--demo-passwort <pw>]`. Voraussetzung: Kernel lief einmal mit der neuen `tenant.json`; `KERNEL_MODUL_URL` und `KERNEL_DB_MODULE_SECRET` wie beim Kernel, `S4_APP_ENCRYPTION_KEY` (der alte `APP_ENCRYPTION_KEY`) in der Umgebung. Die Quelle wird nur gelesen (`READ ONLY`). Alte UUIDs bleiben, ein zweiter Lauf ändert nichts. Der Bericht zeigt je Schritt gelesen, geschrieben und übersprungen (mit Grund), nie Mails, Namen oder Texte. Übernommen werden Konten (Mail entschlüsselt), Profile (Name, „Über mich“, Sichtbarkeit), Chats mit Nachrichten (Direktchats), Aushänge, Swipes und Treffer, Meldungen, Sperren, Support-Anfragen. Nicht übernommen: Medien (Bilder, Audio), Passwörter (bcrypt ist im Kernel nicht prüfbar, die Konten haben kein Passwort; es gibt noch kein „Passwort vergessen“), Kontaktanfragen, Blocks, Benachrichtigungen. `--demo-passwort` setzt für alle Konten dasselbe Passwort und ist nur für Demo-Kopien gedacht. Echte Daten (z. B. das Backup von kiez) nur mit Saos' Freigabe. Die Test-Demo-Datenbank bauen `bin/umzug-s4/alt-schema.sql` und `bin/umzug-s4/demo-alt.mjs`.

**Browser-Prüfung** je Kunde: `packages/web/app/e2e-kunde.mjs <slug>` (Kernel + App laufen, `KERNEL_TEST_PG`, `PLAYWRIGHT_MODULE`). Er prüft Theme, Owner-Setup, Demo-Umzug mit Anmeldung eines Hero-Kontos, Registrieren, Profil mit Bild, Chat live, kiez: Aushang/Antwort/Benachrichtigung/Meldung im Admin, campus-match: Like → Treffer, Support-Ticket als Gast, DSGVO-Export, Nutzer-Admin.

## Was fehlt

- ~~Keine echte Frontend-App, keine Login-Seite~~ (seit U-s2): `packages/web/src/app.tsx` (`starteApp`, der einzige App-Einstieg) und `konto-seiten.tsx` (`/konto/anmelden`). `bin/kernel-export.mjs` erzeugt bei `auslieferung: "kernel"` die App-Hülle `app.html`, bei `auslieferung: "app"` (ohne `inhalte`, z. B. Community) ist die Hülle auch `index.html` und `404.html` (U-app). Welche Pfade Caddy an die Hülle gibt, schreibt `--caddy <datei>` aus den aktiven Modulen mit `ui.seiten` (`/konto`, `/admin`, `/<modul>`, bei `app` auch `/`). Die Demo unter `packages/web/demo` bleibt ein Beispiel.
- ~~Kein Compose/Caddy für den Kernel~~ (seit U-s1 vorhanden): `packages/betrieb/kernel/` (Compose, Caddy, Dockerfile), `kernel-start.mjs --host 0.0.0.0` im Container, CLI `mylib up|smoke|deploy|admin <slug>` für Kunden mit `tenant.json` (`module`). Noch ohne SPA-App, ohne DB-Sicherung und ohne Rechtstexte in der DB.
- **Passwort ändern oder zurücksetzen, Zwei-Faktor- und Passkey-Verwaltung** haben keine Seite (die API gibt es).
- Eine Seite für den ersten Owner (`/setup`) gibt es nicht: `POST /api/konto/setup` mit dem Header `x-setup-token`.

## Kunden mit Kernel (U-s1)
`node bin/mylib.mjs new <slug> --from pizzeria --port 8080`, `mylib check|up|smoke <slug>`; Export allein: `node bin/kernel-export.mjs --tenant <slug> --aus <ordner> [--url https://…] [--caddy <datei>]`. Ablauf in `AGENTS.md` (Abschnitt Kernel).

## S2-Kunden auf dem Kernel (U-s2)
halde, kern und zirbn sind Kernel-Kunden: `clients/<slug>/tenant.json` (Module, Theme, Rahmen), `inhalte/start.json`, `rechtstexte/*.json`, `scene.ts` (3D-Szene, Kunden-Code), `package.json` (Schriften, three). Katalog (Produkte, Optionen, Varianten, Pfand) liegt in der DB: `node bin/s2-umstellen.mjs daten <slug> --url <url> --steuersatz <n>` überträgt ihn aus `client.json` (nur Migration, idempotent); danach pflegt die Inhaberin ihn unter `/admin/katalog`. Ohne Steuersätze (Saos) bleibt die Kasse „nicht eingerichtet“. Lokal ohne Docker: `bin/s2-browser.mjs` (Kernel, Export, Browser, siehe Dateikopf).
