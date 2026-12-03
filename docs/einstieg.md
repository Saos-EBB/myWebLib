# Einstieg: starten und zurechtfinden

Kurzer Spickzettel. Details stehen in den verlinkten `AGENTS.md`.

## 1. Was ist das hier?

Eine Bibliothek, um Kundenseiten günstig zu bauen. Es gibt **Skelette** (fertiger Code, je Stufe einer) und **Kunden** (nur Daten). Ein Kunde wählt im `client.json` seine Stufe (`tier`), und `mylib` startet dafür das passende Skelett mit seinen Daten.

| Stufe | Was | Skelett | Beispiel-Kunden |
|---|---|---|---|
| s1 | Visitenkarte: 3D-Szene + Scroll-Story, nur nginx | `skeletons/s2-product` | `werkraum` |
| s2 | Produktseite mit Kasse, Kontakt, Newsletter, Admin | `skeletons/s2-product` | `halde`, `kern`, `zirbn` |
| s3 | Shop (aus shop00, Next.js + Nest) | `skeletons/s3-shop` | `maschenwerk` |
| s4 | Community (aus YourBrand, Next.js + Nest + PostGIS, Redis, MinIO) | `skeletons/s4-community` | `kiez`, `campus-match` |

**Goldene Regel:** Für einen Kunden nur `clients/<slug>/` ändern. Was im Skelett fehlt, wird allgemein eingebaut, nie für einen einzelnen Kunden.

## 2. Starten

Einmal nach dem Klonen:

```bash
npm install
npm test            # baut packages/ und lässt alle Tests laufen
npm run typecheck
```

Jeder Kunde braucht zuerst eine `.env`. Sie ist nicht im Git, bei s2–s4 stehen frisch erzeugte Geheimnisse drin. Ein Port pro Kunde, damit mehrere gleichzeitig laufen können:

```bash
node bin/mylib.mjs env halde --port 8080
```

Dann:

```bash
node bin/mylib.mjs up halde      # Docker-Stack bauen und starten, wartet bis alles gesund ist
node bin/mylib.mjs smoke halde   # Smoke-Test gegen den laufenden Stack
node bin/mylib.mjs logs halde    # Logs mitlesen
node bin/mylib.mjs down halde    # stoppen (Daten in den Volumes bleiben)
```

Danach im Browser `http://localhost:<port>` öffnen.

| Stufe | Besonderheit nach `up` |
|---|---|
| s1 | nichts weiter. Admin, Sicherung und API gibt es nicht. |
| s2 | Verwaltung unter `/admin.html`, das Passwort ist `ADMIN_PASSWORD` in der `.env`. Zahlungen laufen lokal über die Testkasse (`PAYMENTS=fake`). |
| s3 | `mylib admin <slug> <mail>` legt die Inhaberin an, Login unter `/login` |
| s4 | `mylib admin <slug>` legt den Owner an. `/setup` verlangt den `SETUP_TOKEN` aus der `.env` (Header `x-setup-token`, im Web-Formular als Feld). Ohne `SMTP_HOST` und Resend-Key stehen Mails im Backend-Log (`mylib logs`); lokal fängt Mailpit sie ab (`mylib up` zeigt die Adresse). |

Alle Befehle (die Liste steht auch oben in `bin/mylib.mjs`):

```
new <slug> --from <vorlage> --port <p>   neuen Kunden aus einer Vorlage anlegen (inkl. .env)
env <slug> --port <p>                    nur .env anlegen
check <slug>                             client.json prüfen
up | down | logs | smoke <slug>          lokaler Stack
deploy <slug>                            Betrieb mit Domain, Caddy (TLS) und nächtlicher Sicherung
backup <slug>                            sofort sichern (s2–s4)
admin <slug> <mail>                      ersten Admin anlegen (s3, s4)
```

Ohne Docker entwickeln (schneller beim Basteln):
- **s1/s2:** `CLIENT=clients/<slug> npm run dev -w skeletons/s2-product/web` startet Vite mit Hot Reload. Für s2 braucht es zusätzlich die API und Postgres, siehe [S2 → Ohne Docker](../skeletons/s2-product/AGENTS.md#ohne-docker).
- **s3:** `cd skeletons/s3-shop && ./dev.sh up` startet Backend :4200 und Frontend :4201, siehe [S3 → Commands](../skeletons/s3-shop/AGENTS.md#commands).
- **s4:** in myLib nicht durchgespielt, Docker nehmen.

## 3. Wo liegt was?

```
bin/mylib.mjs          die CLI. Oben TIERS: pro Stufe Compose-Dateien, .env-Vorlage, Betriebs-Prüfung, Smoke
packages/
  core/                Steckbrief: client.schema.json (Schema), src/types.ts (Typen),
                       src/client.ts (laden + prüfen), src/derive.ts (Theme → CSS, Varianten)
  payment/             Zahlung: Stripe + Testkasse (fake)
  mail/                Mail-Rahmen im Kunden-Theme, SMTP (nodemailer), Resend oder nur Log
skeletons/
  s2-product/          s1 + s2 (siehe unten)
  s3-shop/             Kopie shop00: backend/ (Nest), frontend/ (Next.js), deploy/, dev.sh
  s4-community/        Kopie YourBrand: backend/, frontend/, deploy/
clients/<slug>/        ein Kunde: client.json + je nach Stufe scene.ts, site.json, tenant.json, Logo; .env (nicht im Git)
docs/                  build-log.md (was wann gebaut wurde und warum), dieser Zettel
.github/workflows/ci.yml   CI: Typen, Tests, Builds, S2-Smoke, S3-Checks (S4 ist nicht drin)
```

### s1/s2-Skelett (`skeletons/s2-product`)

Wenn du die Seite verstehen willst, lies in dieser Reihenfolge:

1. `clients/halde/client.json`: Inhalte, Produkte, Theme. Das ist der Steckbrief.
2. `web/render.ts`: schreibt beim Build alles aus `client.json` ins HTML, Seite für Seite.
3. `web/src/story.ts`: 3D-Canvas und Scroll-Story. Ruft `buildScene()` aus `clients/<slug>/scene.ts` auf.
4. `web/src/main.ts`: Varianten und Kaufknopf (nur s2). `web/src/static.ts` ist der Einstieg für s1.
5. `api/src/`: Nest. `shop.service.ts` (Bestellung, Preise aus der DB), `payment.controller.ts`, `admin.controller.ts`, `modules/` (Kontakt, Newsletter), `migrations/` (rohes SQL).
6. `smoke.mjs` / `smoke.s1.mjs`: hier sieht man am schnellsten, was die Seite können muss.

Docker: `Dockerfile` mit den Zielen `web`, `api` und `static`. Dazu `compose.yml` (lokal) und `compose.prod.yml` (Betrieb), jeweils auch als `.s1`-Variante.

### s3 / s4

Beide sind große, kopierte Apps. Lies hier nicht den Code von oben nach unten, sondern zuerst die Landkarte in der jeweiligen AGENTS.md:
- s3: [Layout](../skeletons/s3-shop/AGENTS.md#layout). Die Shop-Logik liegt in `backend/src/modules/core/shop/`, Design und Texte des Kunden kommen zur Laufzeit aus `site.json`.
- s4: [Aufbau](../skeletons/s4-community/AGENTS.md#aufbau). Der Mandant steht in `tenant.json`, abgeschaltete Module werden gar nicht geladen (`backend/src/app.module.ts`). Wiederherstellen aus der Sicherung: [Wiederherstellen](../skeletons/s4-community/AGENTS.md#wiederherstellen-getestet).

## 4. Typische Aufgaben

| Ich will … | Dann … |
|---|---|
| einen neuen Kunden | `mylib new <slug> --from <ähnlicher Kunde> --port <frei>`, dann dessen Dateien anpassen. Abläufe je Stufe: [AGENTS.md](../AGENTS.md) |
| Texte oder Farben ändern | `client.json` (s1/s2), `site.json` (s3), `tenant.json` (s4) |
| die 3D-Szene ändern | `clients/<slug>/scene.ts`, Schnittstelle in [S2 → Szene](../skeletons/s2-product/AGENTS.md#szene-clientsslugscenets) |
| ein neues Feld im Steckbrief | `packages/core/client.schema.json` und `src/types.ts` zusammen ändern, Test in `core.test.ts` |
| prüfen, ob alles noch geht | `npm test`, `npm run typecheck`, `mylib up` + `mylib smoke` für einen Kunden je betroffener Stufe |
| nachlesen, warum etwas so ist | `docs/build-log.md`, [HANDOFF.md](../HANDOFF.md) (Hintergrund und Entscheidungen), `git log` |

## 5. Stolpersteine

- Ohne `.env` startet nichts. Nach einem frischen Klon also zuerst `mylib env`.
- `mylib down` löscht keine Daten. Ganz frisch geht es mit `docker volume rm <slug>_…` (vorher `docker volume ls` ansehen).
- `.env`, `clients/*/backups/` und Secrets nie committen.
- s4 steht nicht in der CI. Nach Änderungen dort von Hand `up`, `admin` und `smoke` laufen lassen.
- Quell-Repos (kevdev-casual, shop00, YourBrand) nie ändern, nur daraus kopieren.
