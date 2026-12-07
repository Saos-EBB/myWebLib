# myWebLib auf einen Kernel umbauen

Stand 07.12.2026. Entschieden von Saos: myWebLib wird umgebaut, Sprache **TypeScript**. YourBrand.Java (`yb-java`) ist nur **Vorbild zum Lesen**, dort wird nichts geändert und kein Code kopiert.

## Ziel

Heute hat jedes Skelett ein eigenes Backend (S2 `skeletons/s2-product/api`, S3 `skeletons/s3-shop/backend`, S4 `skeletons/s4-community/backend`). Danach gibt es **einen Kernel** (`packages/kernel`) und **Module** (`modules/<name>`). Ein Kunde wählt seine Module in `clients/<slug>/client.json → modules`. Der Kernel lädt nur diese, in fester Reihenfolge, jedes mit eigenem Postgres-Schema und eigener DB-Rolle.

Frontends bleiben: S1 und S2 Vite, S3 und S4 Next.js. Die API-Pfade bleiben gleich (`/api` bei S2, `/api/v1` bei S3/S4), damit kein Frontend umgebaut werden muss. S1 hat kein Backend und braucht keinen Kernel.

## Grundsätze (aus yb-java übernommen, dort belegt)

| Regel | Vorbild in yb-java |
|---|---|
| Modul = `name`, `requires`, `uses`, `dbPorts`, `dbUses`, `describe`, `start(ctx)` | `kernel/.../module/Module.java:9-41` |
| Startreihenfolge per Kahn, Gleichstand alphabetisch, unbekannte Namen und Zyklen = Startfehler | `kernel/.../module/ModuleLoader.java` |
| Schema und Login-Rolle pro Modul, Migrationen `NNN.sql` ohne Lücken, Checksumme, Advisory-Lock | `kernel/.../db/Migrator.java`, `AGENTS.md:600-606` |
| Module reden nur über Ports (DB-Funktionen `SECURITY DEFINER` mit Grants, oder Code-Ports) und Events | `AGENTS.md` Abschnitt Regeln |
| Ein Modul importiert kein anderes Modul (Test prüft `package.json`) | `arch/ModuleDependencyRulesTest.java` |
| Kernel gibt Config, DB, Routen, Jobs, Events, Mail, Storage, Crypto, Settings, DSGVO-Hooks | `kernel/.../module/ModuleContext.java:98-265` |

Abweichung zu yb-java: HTTP-Host ist **NestJS 11** (wie heute in S2 bis S4), jedes Modul liefert ein Nest-`DynamicModule`. So wandert der bestehende Code fast 1:1, statt neu geschrieben zu werden. Der Kernel baut das `AppModule` aus der geladenen Modulliste (heute schon so in `skeletons/s2-product/api/src/app.module.ts:18-31`).

## Handoffs und Abhängigkeiten

| Nr | Handoff | wartet auf | Umfang heute (Zeilen TS ohne Tests) |
|---|---|---|---|
| H01 | [Kernel-Basis](h01-kernel-basis.md) | – | neu |
| H02 | [Ablaufplan beim Laden](h02-ablaufplan.md) | H01 | neu |
| H03 | [legal](h03-legal.md) | H01 | neu (Rechtstexte liegen heute in S3/S4) |
| H04 | [auth](h04-auth.md) | H03 | S2 Admin+Passkeys ~220, S3 auth ~80 + common/auth, S4 auth 891 |
| H05 | [payment](h05-payment.md) | H01 | S2 ~64, S3 303, S4 589, `packages/payment` |
| H06 | [contact, newsletter](h06-contact-newsletter.md) | H01 | S2 83 |
| H07 | [checkout (S2)](h07-checkout.md) | H04, H05 | S2 shop.service 145 + admin 99 |
| H08 | [S2 auf den Kernel](h08-s2-umstellung.md) | H06, H07 | – |
| H09 | [shop (S3)](h09-shop.md) | H04, H05 | S3 shop 3928 |
| H10 | [S3 auf den Kernel](h10-s3-umstellung.md) | H09 | – |
| H11 | [Community-Basis](h11-community-basis.md) | H04 | S4 media 461, profile 1901, moderation 747, notifications 339, setup 160, cities 68, support 78 |
| H12 | [Community-Sozial](h12-community-sozial.md) | H11 | S4 matching 719, chat 1227 |
| H13 | [Community-Extras](h13-community-extras.md) | H11, H05 | S4 board 366, care 606, hidden 3037 |
| H14 | [S4 auf den Kernel](h14-s4-umstellung.md) | H12, H13 | S4 admin 1646, gdpr 546 |

Zeilen gezählt mit `find … -name '*.ts' ! -name '*.spec.ts' | xargs cat | wc -l`.

## Threads

1. **Thread Kernel** (zuerst, allein): H01, dann H02.
2. Nach Merge von H01 parallel:
   - **Thread legal+auth**: H03, dann H04
   - **Thread payment**: H05
   - **Thread contact/newsletter**: H06
3. Nach H04 und H05: **Thread S2**: H07, dann H08 (wartet auch auf H06).
4. Nach H04 und H05 parallel zu S2: **Thread S3**: H09, dann H10.
5. Nach H04: **Thread S4-Basis**: H11. Danach parallel **Thread S4-Sozial** (H12) und **Thread S4-Extras** (H13). Zum Schluss **Thread S4-Umstellung** (H14).

## Arbeitsweise je Handoff

- Ein logischer Schritt = ein PR, Richtwert ~400 geänderte Zeilen, PRs eines Handoffs als Stack.
- Pro PR: `npm run typecheck && npm test` grün, CI grün, Review durch frischen Subagent gegen den Handoff, Findings als neue Commits.
- Gemergt wird nach Prüfung durch Claude (Auftrag von Saos am 07.12.), Squash, Branch löschen.
- `docs/build-log.md` und die `AGENTS.md` des Moduls im selben PR.
- Scheitert ein Schritt: stoppen und melden.
