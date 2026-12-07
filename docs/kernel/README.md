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
| H15 | [Kernel-Storage S3](h15-storage-s3.md) | H01 | S4 MinIO-Helfer |
| H16 | [Kernel-Echtzeit](h16-echtzeit.md) | H01 | 3 Gateways in S3/S4 |
| H17 | [devseed](h17-demo-daten.md) | H04 + Stufe | S4 seeds, dev-logins |
| H18 | [safeguard (optional)](h18-safeguard.md) | H11, H12 | YourBrand 3452, nicht in myWebLib |

Abhängigkeiten zusätzlich: H11 wartet auf H15 (media braucht S3), H09 PR 6 und H12 PR 4 warten auf H16.

## Alle Module und wo sie landen

Ein Handoff kann mehrere Module enthalten. Jeder Ordner unter `skeletons/*/api/src`, `skeletons/s3-shop/backend/src/modules` und `skeletons/s4-community/backend/src/modules` ist zugeordnet.

| Heute (myWebLib) | Wird | Handoff |
|---|---|---|
| Loader, DB, Migrator, Events, Jobs, Settings (`s3 core/system-settings`, `s4 core/system-settings`), Crypto, Mail (`packages/mail`), DSGVO-Gerüst | Kernel | H01 |
| – (neu) | Ablaufplan | H02 |
| Rechtstexte (S3 site.json, S4 agb.seed) | legal | H03 |
| S2 admin/passkeys, S3 auth + dev-auth, S4 core/auth, S4 core/setup | auth | H04 (+ H17 für dev-auth) |
| S2 payment, S3 core/payment, S4 core/payment (ohne Coins), `packages/payment` | payment | H05 |
| S2 modules/contact, modules/newsletter | contact, newsletter | H06 |
| S2 shop.service + public/admin | checkout | H07 |
| S3 core/shop, shop-alerts | shop | H09 |
| S4 core/media | media | H11 |
| S4 core/profile, core/cities | profile | H11 |
| S4 core/moderation | security | H11 |
| S4 core/notifications | notifications | H11 |
| S4 core/support | support | H11 |
| S4 core/matching | connections, discover | H12 |
| S4 core/chat | chat | H12 |
| S4 core/board | board | H13 |
| S4 core/care (caretaker, orgs) | care | H13 |
| S4 hidden/coin + Coins aus core/payment | coins | H13 |
| S4 hidden/beef, teeth, badge | hidden | H13 |
| S4 core/shop | shop (H09) oder eigenes Modul, Entscheidung in H13 PR 5 | H13 |
| S4 core/admin | in die Fachmodule + Rest-Modul admin | H14 |
| S4 core/gdpr | Kernel-Hooks je Modul | H14 |
| S4 common/storage (MinIO) | Kernel-Storage | H15 |
| S3/S4 Gateways, redis-io.adapter | Kernel-Echtzeit | H16 |
| S4 database/seeds, dev-logins | devseed | H17 |
| S4 modules/shared (broker, events) | entfällt, ersetzt durch Kernel-Events und Ports | H01 |
| YourBrand core/safeguard (nicht in myWebLib) | safeguard, optional | H18 |

Nicht als Kernel-Modul: `webLab/*` (Frontend-Bausteine: web-kit, design, face-dots, legal-Vorlagen, smoke, vite-plugins, api-proxy, tools) und S1 (statisch, kein Backend). Noch nirgends gebaut und darum ohne Handoff: Content-Modul (Texte, FAQ) und Bewertungen (`HANDOFF.md:104`).

Zeilen gezählt mit `find … -name '*.ts' ! -name '*.spec.ts' | xargs cat | wc -l`.

## Threads

1. **Thread Kernel** (zuerst, allein): H01, dann H02.
2. Nach Merge von H01 parallel:
   - **Thread legal+auth**: H03, dann H04
   - **Thread payment**: H05
   - **Thread contact/newsletter**: H06
3. Nach H04 und H05: **Thread S2**: H07, dann H08 (wartet auch auf H06).
4. Nach H04 und H05 parallel zu S2: **Thread S3**: H09, dann H10.
5. Nach H01: H15 und H16 im **Thread Kernel** (nach H02).
6. Nach H04 und H15: **Thread S4-Basis**: H11. Danach parallel **Thread S4-Sozial** (H12) und **Thread S4-Extras** (H13). Zum Schluss **Thread S4-Umstellung** (H14). H17 (devseed) baut jeweils der Umstellungs-Thread der Stufe mit, H18 nur auf Wunsch.

## Arbeitsweise je Handoff

- Ein logischer Schritt = ein PR, Richtwert ~400 geänderte Zeilen, PRs eines Handoffs als Stack.
- Pro PR: `npm run typecheck && npm test` grün, CI grün, Review durch frischen Subagent gegen den Handoff, Findings als neue Commits.
- Gemergt wird nach Prüfung durch Claude (Auftrag von Saos am 07.12.), Squash, Branch löschen.
- `docs/build-log.md` und die `AGENTS.md` des Moduls im selben PR.
- Scheitert ein Schritt: stoppen und melden.
