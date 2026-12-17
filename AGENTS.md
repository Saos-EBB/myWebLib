# AGENTS.md (Root)

Für Agents, die hier eine Kundenseite erzeugen oder die Lib erweitern.

## Grundregeln
1. **Kunde = Daten.** Ein Kunde ist `clients/<slug>/`: Kernel-Kunden (S1 seit U-s1) haben `tenant.json`, `inhalte/*.json`, `rechtstexte/*.json`, `public/`; alte Kunden `client.json` (Steckbrief, Schema in `packages/core/client.schema.json`); dazu `scene.ts` (3D-Szene) und `package.json` (Schriften, three). Beim Anpassen nur dort arbeiten.
2. **Skelett-Code ist tabu für Kundenwünsche.** Kein Kundenname, keine Kundenfarbe, kein Kundentext in `skeletons/` oder `packages/`. Fehlt etwas, wird das Skelett allgemein erweitert (neuer Block-Typ, neues Token), nie für einen Kunden verbogen.
3. **Design nur über Tokens** (`theme.tokens` → CSS-Variablen) und Block-Typen. Logik nicht anfassen.
4. **Identität an einer Stelle:** slug in `tenant.json` (Kernel-Kunden) bzw. `client.json` (alte Kunden); Ports, DB-Name, Secrets in `clients/<slug>/.env` (von `mylib env` erzeugt, nicht im Git).
5. Jede neue Seite muss webLab/checkliste.md erfüllen.
6. **Quell-Repos** (kevdev-casual, kev.dev, shop00, YourBrand) werden nicht verändert, nur daraus kopiert. Herkunft im Dateikommentar nennen.
7. **Lizenzen fremder Quellen:** Code, Abhängigkeiten und Texte nur aus Apache-2.0, MIT, BSD oder ISC. Copyleft (GPL, AGPL, LGPL, MPL, CC BY-SA, …) nur nach Rückfrage bei Saos, auch wenn nur die Idee übernommen wird. Bei Doppellizenz die freie wählen und in der Herkunft nennen. Freigegebene Ausnahmen: `@axe-core/playwright` (MPL-2.0, nur devDependency im Smoke-Test, nie ausgeliefert), OWASP Cheat Sheets (CC BY-SA 4.0, nur lesen und verlinken, Inhalte in eigenen Worten), `sharp` (Apache-2.0, mitgeliefertes libvips LGPL-3.0; nur als Build-Werkzeug für Bildvarianten in `skeletons/s2-product/web`, nie ausgeliefert. In den S3/S4-Backends lief sharp schon vorher serverseitig), PostGIS (GPL-2.0-or-later; nur als Datenbank-Extension für `module/orte`, per `sql/superuser.sql` eingerichtet, nichts davon kopiert oder ausgeliefert; Saos 2026-12-16). Ausgelieferte fremde Teile kommen in die `NOTICE.md` der Seite.

## Neuer Kunde: immer aus einer Kernel-Vorlage
Alle vier Stufen laufen über den Kernel. Ein Kunde ist `clients/<slug>/`: `tenant.json` (Marke, Theme, aktive Module samt Config, `auslieferung`), je nach Auslieferung `inhalte/<seite>.json` (Seiten aus Blöcken, Block-Typen in `module/inhalte/AGENTS.md`), `rechtstexte/{impressum,datenschutz}.json` (Pflicht, `agb.json` freiwillig), `public/` bzw. `logo.svg` und `favicon.png`, `scene.ts` (3D, optional, `@studio` kommt aus `packages/web`) und `package.json` (Fontsource-Schriften). Anlegen immer mit
`node bin/mylib.mjs new <slug> --from <kernel-kunde> --port <frei>`: kopiert die Vorlage ohne `.env`, `backups`, `node_modules`, setzt `slug`, Paketname und den Medien-Pfad, schreibt eine `.env` mit frischen Geheimnissen (`mylib env <slug> --port <frei>` legt nur die `.env` an, z. B. nach frischem Clone) und trägt den Workspace ins Lockfile ein (mitcommitten). Die Werte der Vorlage (Texte, Fotos, Marke, Rechtstexte) sind Demo und werden ersetzt; Rechtstexte sind Entwürfe und müssen vor dem Livegang geprüft werden. Werte, die nur Saos festlegt (Preise, Steuersätze, Fristen, Versandarten), stehen `null` in der `tenant.json`; ohne sie ist die Kasse „nicht eingerichtet“.

Die Auslieferung steht in `tenant.json → auslieferung`:
- `statisch`: nur Caddy mit dem Export, keine API, keine Konten. Module nur `inhalte`, `web-kit`.
- `kernel` (Standard): Postgres + Kernel + Caddy; Seiten aus `inhalte` als Export, Modul-Seiten (Warenkorb, Kasse, Verwaltung, Anmeldung) als App.
- `app`: wie `kernel`, aber ohne `inhalte`: die App ist die ganze Seite (Community, Plattformen), `/` leitet auf den ersten sichtbaren Menüpunkt. Postgres mit PostGIS nur, wenn das Modul `orte` aktiv ist.

Gemeinsame Befehle: `node bin/mylib.mjs check <slug>` (Export-Prüfung: Blöcke, Anker, Theme, Schriften, Rechtstexte, Module), `up <slug>`, `smoke <slug>` (muss grün sein), `down`, `logs`; bei `kernel` und `app` direkt nach `up` `mylib admin <slug> <mail>` (legt den Owner an, Passwort = `ADMIN_PASSWORD` aus der `.env`). Betrieb: `.env` mit Domain (`SITE_ADDRESS`, `PUBLIC_URL=https://<Domain>`), bei `kernel`/`app` SMTP und `SECURITY_EMAIL`, dann `mylib deploy <slug>`. Ablaufplan für den PR: `node bin/kernel-export.mjs --tenant <slug> --ablaufplan`. Docker-Programm anders (z. B. podman): `MYLIB_DOCKER=podman`. Technik: `packages/betrieb/kernel/` (Dockerfile, Compose, Caddy, Postgres-Image, Smoke), `bin/kernel-export.mjs`, `bin/mylib-kernel.mjs`.

### S1, Visitenkarte ohne Kasse (`statisch`)
1. `node bin/mylib.mjs new <slug> --from werkraum --port <frei>` (Produkt/Handwerk mit 3D-Szene) oder `--from pizzeria` (Restaurant, Café, Imbiss: fester Kopf mit Fotos, Speisekarte mit Filtern nach Kategorie/Merkmal/Allergen, Galerie, klebende Leisten).
2. `tenant.json`: `marke`, `theme.tokens` (nur Kernel-Tokens: bg, text, text-soft, accent, on-accent, glow, line, font-display, font-body), `theme.schriften` (Fontsource-Dateien aus der `package.json`), `module.inhalte` (`startseite`, `rahmen` mit Logo, Fußzeile, Navigation mit `#anker`; `geschaeft` für JSON-LD). Seiten in `inhalte/<pfad>.json`; Logo, Fotos, Karte und Allergene durch die echten ersetzen. 3D: `scene.ts`; ohne 3D eine `inhalte.fotobuehne` und `scene.ts` löschen. Schriften in `package.json`, dann `npm install`.
3. `check`, `up`, `smoke`.

### S2, Produktseite mit Kasse (`kernel`)
1. `mylib new <slug> --from halde --port <frei>` (mit Kontaktformular) oder `--from zirbn`.
2. Wie S1, dazu die Module `medien`, `katalog`, `bestellung`, `zahlung` (lokal `fake`, im Betrieb Stripe), `kontakt`, `newsletter` in `tenant.json` (`inhalte.fremdeBloecke`); der Kaufen-Block (`bestellung.kaufen`/`bestellung.zubehoer`) steht je Schritt in `inhalte/start.json`. Produkte, Optionen, Varianten und Pfand legt die Inhaberin unter `/admin/katalog` an.
3. `check`, `up`, `admin`, `smoke`.

### S3, Shop (`kernel`)
1. `mylib new <slug> --from maschenwerk --port <frei>`.
2. `tenant.json`: Marke und Rechtliches (`marke`, `rechtstexte/*` mit AGB, `module.rechnungen.firma`), Theme (`theme.tokens` hell, `theme.dunkel`, `theme.standardLook: "dunkel"` für einen dunklen Standard), Module wie S2 dazu `rechnungen`, `reklamation`, `bewertungen`; `module.katalog.produktseite` gibt `/katalog/:slug` Kopf, Fuß, Kaufen-Formular und Verweise. Texte in `inhalte/*.json`, Logo, Favicon und Bilder in `public/`, Schriften in `package.json`.
3. `check`, `up`, `admin`, `smoke`. Produkte, Fertigungszeit, Fotos, Bestellungen, Rabatte, Rechnungen (Storno), Reklamationen und Bewertungen pflegt die Inhaberin unter `/admin/…`.

### S4, Community (`app`)
1. `mylib new <slug> --from kiez --port <frei>` (Aushänge, Chat, Moderation) oder `--from campus-match` (Matching).
2. `tenant.json`: `marke` (`name`, `rechtlicherName`, `adresse`, `email`), `theme` (`tokens`, `dunkel`, `standardLook`), `sprachen`, `module` (`konto` mit `registrierung` und `standardRollen`, `profil`, `medien` mit `speicher.pfad`, `benachrichtigungen`, `moderation`, `support`, `chat`, `orte`, dazu `board` bzw. `matching`); `logo.svg` und `favicon.png` im Kundenordner; `rechtstexte/*` (Entwurf aus der Marke). Werte für Moderation (Wortliste, Auto-Sperre) und Orte (Datenquelle) legt Saos fest, sie stehen leer.
3. `check`, `up`, sofort `mylib admin <slug> <mail>` (der Owner entsteht über `/api/konto/setup` mit dem `SETUP_TOKEN` aus der `.env`, `mylib admin` schickt ihn mit), `smoke`. Daten aus einem alten S4-Stack: `node bin/umzug-s4.mjs` (siehe `docs/starten.md`, echte Daten nur mit Saos' OK).

## Prüfen
- `npm test` (core, payment, Kernel, Module, Web, bin-Tests zu `messen`, Export, CLI und Smoke für Kernel-Kunden, CI-Dateien, Umstellung und Kauf-Durchlauf der S2-/S3-Kunden, `umzug-s4`), `npm run typecheck`. Hardwarebedarf der Module: `npm run messen` (trägt `bedarf` in die Manifeste ein, danach `npm run katalog`), Ollama-Modelle: `npm run messen:modelle`
- Smoke-Test gegen den laufenden Stack (s. o.)
- CI (`.github/workflows/ci.yml`, Job `lib`): Test-DB aus `packages/betrieb/kernel/postgres.Containerfile` (pgvector + PostGIS), `npm run typecheck`, `npm test`, `npm run lizenzen`, `bin/ci-kunden.sh` (Export jedes `clients/*/tenant.json`: statisch, kernel, app, dazu die Caddy-Pfade) und `bin/smoke-matrix.sh` ohne DB (`SMOKE_OHNE_DB=1`) und mit DB (`KERNEL_TEST_PG`); dazu Job `audit` (`npm audit`). Lokal dieselben Befehle. Den echten Stack je Kunde (`mylib up`/`smoke` mit podman) baut die CI nicht, das ist die lokale Abnahme. Neue Kunden werden automatisch mitgeprüft.

## Arbeitsweise
Ein Commit pro logischem Schritt, kein Push ohne Ansage.
