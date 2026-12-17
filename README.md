# myLib

Bibliothek aus Skeletten und Modulen für Webseiten, Shops und Webapps. Ziel: Kundenseite in einem Durchgang erzeugen, ein Tag Debugging, nach 2–3 Tagen live.
**Überblick in 5 Minuten: [docs/overview.md](docs/overview.md).** Hintergrund und Entscheidungen: [HANDOFF.md](HANDOFF.md). Starten und zurechtfinden: [docs/einstieg.md](docs/einstieg.md), Kernel mit Modulen: [docs/starten.md](docs/starten.md).

## Stufen

| Stufe | Inhalt | Stand |
|---|---|---|
| **S1 Visitenkarte** | Vite + three.js, Inhalte und Tokens aus JSON, nur nginx (keine Kasse, keine API, keine DB) | im S2-Skelett als `tier: "s1"` ([Abschnitt S1](skeletons/s2-product/AGENTS.md#s1-visitenkarte-tier-s1-beispiel-clientswerkraum)), Beispiel `clients/werkraum` |
| **S2 Produktseite** | S1 + Nest-API + Postgres: Gast-Kasse für wenige Produkte mit Varianten, Kontakt, Newsletter, Admin | **[skeletons/s2-product](skeletons/s2-product/AGENTS.md)**, Beispiel `clients/halde` |
| S2+ | plus Konfigurator, Bündel, Pfand, Zubehör | im S2-Skelett, Beispiele `clients/kern`, `clients/zirbn` |
| **S3 Shop** | Commerce aus shop00, Next.js, Verwaltung, Rechnungen | **[skeletons/s3-shop](skeletons/s3-shop/AGENTS.md)**, Beispiel `clients/maschenwerk` (Design und Texte in `site.json`, Skelett neutral) |
| **S4 Community** | Whitelabel-Community aus YourBrand (Mandant = `tenant.json`, Module an/aus, Theme), eigener Stack pro Kunde | **[skeletons/s4-community](skeletons/s4-community/AGENTS.md)**, Beispiele `clients/kiez`, `clients/campus-match` |

## Aufbau

```
packages/core       Steckbrief-Schema (client.schema.json), Prüfung, Varianten, Theme-Tokens → CSS
packages/payment    Zahlung: Interface, Stripe Checkout, Testkasse (fake)
packages/mail       Mail-Rahmen im Kunden-Theme, SMTP, Resend, Log-Mailer
webLab/web-kit      Browser-Helfer (DE/EN-Umschalter, Reveal, Scroll, Medienschutz), nur Quelltext
webLab/face-dots    Foto → ausgeschnittenes Gesicht → Federpunkte/ASCII, nur Quelltext
skeletons/s2-product  web/ (Vite), api/ (Nest), Dockerfile, compose.yml, smoke.mjs
skeletons/s3-shop     Kopie von shop00 (Nest + Next.js), deploy/compose.yml, smoke.mjs
skeletons/s4-community Kopie von YourBrand (Nest + Next.js, PostGIS, MinIO), deploy/compose.yml, smoke.mjs
clients/<slug>      ein Kunde: s1/s2 = client.json + scene.ts + Schriften; s3 = client.json + site.json (Design, Texte) + Logo, about.json, public/; s4 = client.json + tenant.json + Logo; dazu .env (nicht im Git)
bin/mylib.mjs       new | env | check | up | down | logs | smoke | deploy | backup | admin (s3, s4)
bin/messen*.mjs     npm run messen (Hardwarebedarf je Modul, braucht KERNEL_TEST_PG, nur Test-Postgres: löscht dort messen_*-DBs) | npm run messen:modelle (Ollama-Modelle, auf einem Rechner mit Ollama), Doku docs/plan/messung.md
```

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

Seite: http://localhost:8080, Verwaltung: http://localhost:8080/admin.html (Passwort in `clients/halde/.env`).

Neuer Kunde:

```bash
node bin/mylib.mjs new kunde --from halde --port 8081
```

Betrieb mit Domain, TLS und Sicherung: `node bin/mylib.mjs deploy <slug>`, Schritte in [skeletons/s2-product/AGENTS.md](skeletons/s2-product/AGENTS.md#betrieb-aus-shop00deploy).

Ohne Docker entwickeln: siehe [skeletons/s2-product/AGENTS.md](skeletons/s2-product/AGENTS.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) bei Push und PR auf `main`, Job `lib`: Test-DB aus `packages/betrieb/kernel/postgres.Containerfile`, Typen, Tests, Lizenzen, Export jedes `clients/*/tenant.json` (`bin/ci-kunden.sh`), Smoke-Matrix ohne und mit DB; dazu `audit`. Die CI läuft zurzeit nicht (Actions-Abrechnung), dieselben Befehle laufen lokal; Details in [AGENTS.md](AGENTS.md#prüfen).
