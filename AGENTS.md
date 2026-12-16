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

## Ablauf neuer Kunde (Kernel, S1 Visitenkarte; Vorlage auch für die Umstellung von S2–S4)
Kunde = `clients/<slug>/tenant.json` im Kernel-Format (Schlüssel `module`), Seiten als Daten für `inhalte`. Kein Skelett nötig.
1. `node bin/mylib.mjs new <slug> --from pizzeria --port <frei>` (Restaurant, Café, Imbiss: Fotos, Speisekarte mit Filtern, Galerie; Tischlerei/Produkt mit 3D: `--from werkraum`). Kopiert ohne `.env`, `backups`, `node_modules`, `client.json`, schreibt `.env` mit frischen Geheimnissen und trägt den Workspace ins Lockfile ein (mitcommitten).
2. `clients/<slug>/tenant.json` füllen: `marke` (Name, Rechtliches), `theme.tokens` (nur Kernel-Tokens: bg, text, text-soft, accent, on-accent, glow, line, font-display, font-body) und `theme.schriften` (Fontsource-Dateien aus der `package.json` des Kunden), `module.inhalte.rahmen` (Logo, Fußzeile, Navigation mit `#anker`) und `geschaeft` (JSON-LD). `auslieferung`: `"statisch"` (nur Dateien, Module `inhalte`, `web-kit`) oder `"kernel"` (Postgres + Kernel + Caddy, für Module mit API).
3. Seiten in `clients/<slug>/inhalte/<pfad>.json` (`{ titel, beschreibung, bloecke, veroeffentlicht }`, Block-Typen in `module/inhalte/AGENTS.md`), Rechtstexte in `rechtstexte/impressum.json` und `datenschutz.json`, Bilder und Logo in `public/`, optional `scene.ts` (3D, `@studio` kommt aus `packages/web`). Schriften in `package.json` (Fontsource), dann `npm install`.
4. `node bin/mylib.mjs check <slug>` (Export-Prüfung: Blöcke, Anker, Theme, Schriften, Rechtstexte), `node bin/mylib.mjs up <slug>`, `node bin/mylib.mjs smoke <slug>`. Muss grün sein. Ablaufplan für den PR: `node bin/kernel-export.mjs --tenant <slug> --ablaufplan`.
5. Betrieb: `.env` mit Domain (`SITE_ADDRESS`, `PUBLIC_URL=https://<Domain>`), `mylib deploy <slug>`. Bei `auslieferung: "kernel"` zusätzlich `mylib admin <slug> <mail>` (Owner über `/api/konto/setup`), SMTP und `SECURITY_EMAIL` in der `.env`.
Docker-Programm anders (z. B. podman): `MYLIB_DOCKER=podman`. Technik: `packages/betrieb/kernel/` (Dockerfile, Compose, Caddy, Smoke), `bin/kernel-export.mjs` (Static Export), `bin/mylib-kernel.mjs`.

## Ablauf neuer Kunde (S2, Produktseite mit Kasse; seit U-s2 auf dem Kernel)
halde, kern und zirbn sind Kernel-Kunden (`tenant.json` mit Schlüssel `module`), `mylib new <slug> --from halde --port <frei>` nimmt darum den Kernel-Ablauf von oben (kopiert ohne `client.json`).
1. `clients/<slug>/tenant.json` (Marke, Theme-Tokens, `module`: inhalte mit `fremdeBloecke`, katalog, bestellung, zahlung, kontakt/newsletter nach Bedarf), `inhalte/start.json` (Bühne mit `bestellung.kaufen`/`bestellung.zubehoer` je Schritt), `rechtstexte/*.json`, `scene.ts` (Schnittstelle: `skeletons/s2-product/AGENTS.md`, importiert `@studio`), Schriften in `package.json` und `theme.schriften`, dann `npm install`.
2. `node bin/mylib.mjs check <slug>`, `up <slug>`, `admin <slug> <mail>`. Produkte, Optionen, Varianten und Pfand legt die Inhaberin unter `/admin/katalog` an. Saos-Werte (Steuersätze, Versandsteuer, Link-Tage, Pfandsteuer) stehen `null` in der `tenant.json`, bis sie festgelegt sind; ohne sie ist die Kasse „nicht eingerichtet“.
3. `node bin/mylib.mjs smoke <slug>`. Muss grün sein. Browser-Abnahme: `bin/s2-browser.mjs` (Dateikopf).
Die Umstellung eines alten S2-Kunden (client.json → Kernel) macht `bin/s2-umstellen.mjs` (`dateien`, `daten`). `client.json` und `skeletons/s2-product` bleiben bis U-loeschen liegen.

## Ablauf neuer Kunde (S3, Shop; seit U-s3 auf dem Kernel)
maschenwerk ist Kernel-Kunde (`tenant.json` mit Schlüssel `module`: inhalte, web-kit, medien, katalog, bestellung, zahlung, rechnungen, reklamation, bewertungen, kontakt, newsletter), `mylib new <slug> --from maschenwerk --port <frei>` nimmt darum den Kernel-Ablauf von oben.
1. `clients/<slug>/tenant.json` (Marke, Rechtliches, `theme.tokens` hell, `theme.dunkel`, Schriften, `module`), `inhalte/*.json` (Start, Über mich, Wunschstück mit `kontakt.formular`, Widerruf, Versand), `rechtstexte/{impressum,datenschutz,agb}.json`, Logo, Favicon und Bilder in `public/`, Schriften in `package.json`, dann `npm install`. `module.katalog.produktseite` gibt den Produktseiten (`/katalog/:slug`) Kopf, Fuß, Kaufen-Formular und Verweise.
2. `node bin/mylib.mjs check <slug>`, `up <slug>`, `admin <slug> <mail>`. Produkte, Varianten, Fertigungszeit und Fotos legt die Inhaberin unter `/admin/katalog` an, Bestellungen, Rabatte, Rechnungen (Storno), Reklamationen und Bewertungen unter `/admin/…`. Saos-Werte (Steuersätze, Versandarten, Link-/Verfall-/Nachfass-Fristen, Reklamationsfrist) stehen `null` in der `tenant.json`, bis sie festgelegt sind; ohne sie ist die Kasse „nicht eingerichtet“.
3. `node bin/mylib.mjs smoke <slug>`. Muss grün sein. Browser-Abnahme: `bin/s3-browser.mjs` (Dateikopf).
Die Umstellung eines alten S3-Kunden (site.json, about.json und alte Datenbank → Kernel) macht `bin/s3-umstellen.mjs` (`dateien`, `daten`, Muster `s2-umstellen`). `client.json`, `site.json`, `about.json` und `skeletons/s3-shop` bleiben bis U-loeschen liegen.

## Ablauf neuer Kunde (S4, Community, auf dem Kernel)
`clients/kiez` und `clients/campus-match` laufen seit U-s4 nur über Kernel + Module (`bin/kernel-start.mjs`, App `packages/web/app`); das Skelett `skeletons/s4-community` bleibt bis U-loeschen liegen, wird aber nicht mehr gebraucht.
1. Neuer Kunde von Hand: `clients/<slug>/` mit `client.json`, `tenant.json` im Kernel-Format (`marke`, `theme` mit `tokens`/`dunkel`/`standardLook`, `sprachen`, `module`; Beispiel `clients/kiez/tenant.json`), `logo.svg`, `favicon.png`.
2. Eigene Postgres-DB mit PostGIS (Modul `orte`), Umgebung wie in `docs/starten.md`, `node bin/kernel-start.mjs --tenant <slug>`, ersten Owner per `POST /api/konto/setup` anlegen.
3. App: `MYLIB_TENANT=<slug> npm run app:build -w packages/web`, ausliefern `packages/web/app/dist/<slug>`. `npm run smoke -- --tenant <slug> --module bin/kernel-module.mjs` muss grün sein.
4. Daten aus einem alten S4-Stack: `node bin/umzug-s4.mjs` (siehe `docs/starten.md`, echte Daten nur mit Saos' OK).

## Prüfen
- `npm test` (core, payment, Kernel, Module, bin-Tests zu `messen`, Export und CLI für Kernel-Kunden, Umstellung und Kauf-Durchlauf der S2-/S3-Kunden, `umzug-s4`), `npm run typecheck`. Hardwarebedarf der Module: `npm run messen` (trägt `bedarf` in die Manifeste ein, danach `npm run katalog`), Ollama-Modelle: `npm run messen:modelle`
- Smoke-Test gegen den laufenden Stack (s. o.)
- CI (`.github/workflows/ci.yml`) macht dasselbe bei Push/PR auf `main`: lib (typecheck, test, S2-Build je S1- und S2-Kunde), s2-smoke (`halde`, Postgres, `vite preview` mit `.github/ci/s2-preview.config.ts`), s3 (Backend `jest` + typecheck + lint + Integrationstest gegen Postgres, Frontend `tsc` + lint + test), s4 (Backend `jest` + typecheck über `tsconfig.build.json` + Integrationstests gegen PostGIS, Frontend `tsc`; Lint beider läuft als nicht-blockierender Bericht, da noch offene Meldungen). Alte S1-/S2-Kunden mit `client.json` werden automatisch mitgebaut. Kernel-Kunden (`tenant.json`, ohne `client.json`) baut diese Schleife nicht; für sie prüft nur die smoke-Matrix die Konfiguration, ihren Static Export baut die CI nicht (offen, siehe `docs/plan/status/U-s1.md`).

## Arbeitsweise
Ein Commit pro logischem Schritt, kein Push ohne Ansage.
