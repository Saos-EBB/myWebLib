# AGENTS.md (Root)

Für Agents, die hier eine Kundenseite erzeugen oder die Lib erweitern.

## Grundregeln
1. **Kunde = Daten.** Ein Kunde ist `clients/<slug>/`: `client.json` (Steckbrief, Schema in `packages/core/client.schema.json`), `scene.ts` (3D-Szene), `package.json` (Schriften, three). Beim Anpassen nur dort arbeiten.
2. **Skelett-Code ist tabu für Kundenwünsche.** Kein Kundenname, keine Kundenfarbe, kein Kundentext in `skeletons/` oder `packages/`. Fehlt etwas, wird das Skelett allgemein erweitert (neuer Block-Typ, neues Token), nie für einen Kunden verbogen.
3. **Design nur über Tokens** (`theme.tokens` → CSS-Variablen) und Block-Typen. Logik nicht anfassen.
4. **Identität an einer Stelle:** slug in `client.json`; Ports, DB-Name, Secrets in `clients/<slug>/.env` (von `mylib env` erzeugt, nicht im Git).
5. Jede neue Seite muss webLab/checkliste.md erfüllen.
6. **Quell-Repos** (kevdev-casual, kev.dev, shop00, YourBrand) werden nicht verändert, nur daraus kopiert. Herkunft im Dateikommentar nennen.
7. **Lizenzen fremder Quellen:** Code, Abhängigkeiten und Texte nur aus Apache-2.0, MIT, BSD oder ISC. Copyleft (GPL, AGPL, LGPL, MPL, CC BY-SA, …) nur nach Rückfrage bei Saos, auch wenn nur die Idee übernommen wird. Bei Doppellizenz die freie wählen und in der Herkunft nennen. Freigegebene Ausnahmen: `@axe-core/playwright` (MPL-2.0, nur devDependency im Smoke-Test, nie ausgeliefert), OWASP Cheat Sheets (CC BY-SA 4.0, nur lesen und verlinken, Inhalte in eigenen Worten), `sharp` (Apache-2.0, mitgeliefertes libvips LGPL-3.0; nur als Build-Werkzeug für Bildvarianten in `skeletons/s2-product/web`, nie ausgeliefert. In den S3/S4-Backends lief sharp schon vorher serverseitig), PostGIS (GPL-2.0-or-later; nur als Datenbank-Extension für `module/orte`, per `sql/superuser.sql` eingerichtet, nichts davon kopiert oder ausgeliefert; Saos 2026-12-16). Ausgelieferte fremde Teile kommen in die `NOTICE.md` der Seite.

## Ablauf neuer Kunde (S1, Visitenkarte ohne Kasse)
1. `node bin/mylib.mjs new <slug> --from werkraum --port <frei>` (Restaurant, Café, Imbiss: `--from pizzeria`, fester Kopf mit Fotos, Speisekarte mit Filtern nach Kategorie/Merkmal/Allergen, Galerie, klebende Leisten; Logo, Fotos, Karte und Allergene durch die echten ersetzen)
2. `client.json` füllen (wie S2 ohne Produkte, Kasse, Module; Felder in `skeletons/s2-product/AGENTS.md`, Abschnitt S1), `node bin/mylib.mjs check <slug>`
3. `scene.ts` (3D) oder `page.stage` (Fotos, dann `scene.ts` löschen) und Schriften wie bei S2, dann `npm install`
4. `node bin/mylib.mjs up <slug>` und `node bin/mylib.mjs smoke <slug>`. Betrieb: `mylib deploy <slug>` (nur Domain nötig)

## Ablauf neuer Kunde (S2)
1. `node bin/mylib.mjs new <slug> --from halde --port <frei>`
2. `client.json` mit den Kundeninfos füllen, `node bin/mylib.mjs check <slug>`
3. `scene.ts` ersetzen (Schnittstelle siehe `skeletons/s2-product/AGENTS.md`), Schriften in `package.json` und `theme.fonts`, dann `npm install`
4. `node bin/mylib.mjs up <slug>` und `node bin/mylib.mjs smoke <slug>`. Muss grün sein.

## Ablauf neuer Kunde (S3, Shop)
1. `node bin/mylib.mjs new <slug> --from maschenwerk --port <frei>`
2. `clients/<slug>/site.json` (Name, Rechtliches, Sprache, Hell/Dunkel, Design `theme`, Texte `texts`), Logo und Favicon ersetzen, `about.json` und Bilder in `public/`, `client.json → name` gleich setzen. Ohne `theme`/`texts` ist der Shop neutral; Felder: `skeletons/s3-shop/AGENTS.md`
3. `node bin/mylib.mjs up <slug>`, `mylib admin <slug> <mail>`, `mylib smoke <slug>`. Produkte pflegt die Inhaberin in der Verwaltung.

## Ablauf neuer Kunde (S4, Community)
1. `node bin/mylib.mjs new <slug> --from kiez --port <frei>`
2. `clients/<slug>/tenant.json` (Marke, Farben, Layout, Sprachen, Tier, Module, Impressum; Felder in `skeletons/s4-community/docs/tenants.md`), Logo und Favicon, `client.json → name` = `brand.name`
3. `node bin/mylib.mjs up <slug>`, sofort `mylib admin <slug> <mail>` (`/setup` verlangt `SETUP_TOKEN` aus der `.env`, `mylib admin` schickt ihn mit), `mylib smoke <slug>`

## Prüfen
- `npm test` (core, payment, Kernel, Module, bin-Tests zu `messen`), `npm run typecheck`. Hardwarebedarf der Module: `npm run messen` (trägt `bedarf` in die Manifeste ein, danach `npm run katalog`), Ollama-Modelle: `npm run messen:modelle`
- Smoke-Test gegen den laufenden Stack (s. o.)
- CI (`.github/workflows/ci.yml`) macht dasselbe bei Push/PR auf `main`: lib (typecheck, test, S2-Build je S1- und S2-Kunde), s2-smoke (`halde`, Postgres, `vite preview` mit `.github/ci/s2-preview.config.ts`), s3 (Backend `jest` + typecheck + lint + Integrationstest gegen Postgres, Frontend `tsc` + lint + test), s4 (Backend `jest` + typecheck über `tsconfig.build.json` + Integrationstests gegen PostGIS, Frontend `tsc`; Lint beider läuft als nicht-blockierender Bericht, da noch offene Meldungen). Neuer S1- oder S2-Kunde wird automatisch mitgebaut.

## Arbeitsweise
Ein Commit pro logischem Schritt, kein Push ohne Ansage.
