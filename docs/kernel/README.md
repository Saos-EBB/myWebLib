# myWebLib auf einen Kernel umbauen

Stand 07.12.2026. Ersetzt den Nest-Plan aus #44/#46 (H01–H18).

**Quelle der Entscheidungen:** Chat „Tschobbot-Automatisierung für Mail-Abfragen“, Nachr. 6–45, und `umbau-konzept.md` (Stand 07.12.). Wo das Konzept und der spätere Chat sich widersprechen, gilt der Chat (z. B. Nest → plain `node:http`, ajv → zod). Nachrichten-Nummern stehen in jedem Handoff unter „Beleg“.

YourBrand.Java (`yb-java`) ist nur Vorbild zum Lesen.

## Entscheidungen

| Thema | Entscheidung | Beleg |
|---|---|---|
| Prinzip | Kernel + Module, „alles ist ein Plugin“, Kernel klein | Nachr. 18, 19 |
| Sprache | TypeScript | Nachr. 20 |
| HTTP | plain `node:http` hinter Caddy (TLS, HTTP/2), Node nur HTTP/1.1 intern | Nachr. 22, 23 |
| Runtime | Node 26 LTS, Security-Releases sofort | Nachr. 23 |
| Schema | zod als einzige Quelle für Typen und Validierung | Nachr. 21, 22 |
| Plugins | intern TS im Kernel-Prozess, extern beliebige Sprache über API/Queue | Nachr. 19, 25 |
| DB | Postgres, `pg` + SQL-Migrationen pro Modul, eigenes Schema und Rolle | umbau-konzept, #47 |
| Queue/Cron | pg-boss in Postgres, kein Redis | umbau-konzept, Nachr. 45 |
| Echtzeit | SSE im Kernel, socket.io nur im Modul `chat` | umbau-konzept, Nachr. 39 |
| Frontend | Next raus, Vite + eigener kleiner Router, React, später Preact. SEO-Seiten rendert das Backend | umbau-konzept |
| Baukasten | Tokens → Atome → Blöcke → Layouts → Seiten, Komponenten lesen nur Tokens | Nachr. 19 |
| LLM | lokal, pro Mandant. Einstufen: Nimble 9B / Tev1, Erzeugen: Gemma 4 / Qwen3. Nicht: OpenJev, Llama, Gemma 3 | Nachr. 7, 9, 20 |
| DSGVO | Pflichtangaben im Manifest, Modul ohne `daten` lädt nicht. Auskunft, Löschung, Verarbeitungsverzeichnis automatisch | Nachr. 19, 27 |
| Missbrauch | Meldung an dich ohne Inhalt (Mandant, Art, Zeit), Erkennung zuerst per Regeln | Nachr. 19 |
| Arbeitsverteilung | Einstufen per KI, Zuweisen per Regeln, keine Leistungsdaten | Nachr. 13, 15 |
| Admin | kein Modul, jedes Modul bringt Admin-Seiten, Export, Löschung mit | Nachr. 39, 41 |
| Owner | `studio`: nur Daten, nie Code, Entwurf → Vorschau → Freigabe | Nachr. 43 |
| Lizenzen | MIT/Apache/BSD/ISC | umbau-konzept |

## Teile

- **[Manifest](manifest.md):** Vertrag jedes Moduls, `tenant.json`, was der Kernel beim Start macht, `ctx`.
- **[Verbindungen](verbindungen.md):** alle Module mit `braucht`/`nutzt`, Event-Fluss, Graph.
- **[Beispiel-Kernels](beispiele.md):** halde, maschenwerk, kiez und ein Handwerksbetrieb, jeweils mit erzeugtem Ablaufplan.

### Kernel (immer da, Nachr. 41)

| Nr | Handoff | wartet auf |
|---|---|---|
| ✓ | Loader (#45), Migrator + DB-Zugang pro Modul (#47) | gemergt |
| k00 | [npm-Sicherheit und Node 26](kernel/k00-npm-node.md) | – |
| k01 | [HTTP-Host auf node:http](kernel/k01-http-host.md) | k00 |
| k02 | [Manifest, Loader, tenant.json](kernel/k02-manifest-loader.md) | k01 |
| k03 | [Ablaufplan beim Laden](kernel/k03-ablaufplan.md) | k02 |
| k04 | [Events, Ports, Queue, Cron](kernel/k04-events-queue.md) | k02 |
| k05 | [Konto](kernel/k05-konto.md) | k01, k02 |
| k06 | [DSGVO-Grundgerüst](kernel/k06-dsgvo.md) | k02, k04, k05 |
| k07 | [Audit-Log](kernel/k07-audit.md) | k02 |
| k08 | [Echtzeit SSE](kernel/k08-echtzeit.md) | k01, k05 |
| k09 | [Systemeinstellungen](kernel/k09-einstellungen.md) | k02, k05 |
| k10 | [Mail-Versand](kernel/k10-mail.md) | k04 |
| k11 | [Rechtsseiten, AGB](kernel/k11-rechtsseiten.md) | k02, k05 |
| k12 | [Theme, Marke, i18n](kernel/k12-theme-i18n.md) | k02 |
| k13 | [Lastschutz, Altcha, Webhooks](kernel/k13-lastschutz.md) | k01 |
| k14 | [Smoke-Runner, Strukturtests](kernel/k14-smoke-tests.md) | k02 |

### Frontend

| Nr | Handoff | wartet auf |
|---|---|---|
| f01 | [Vite und eigener Router](frontend/f01-vite-router.md) | k01, k02 |
| f02 | [Lego-Baukasten](frontend/f02-baukasten.md) | k12, f01 |

### Module (28 + studio, Nachr. 41 und 43)

Bauwelle = wie tief die `braucht`-Kette ist. Welle 1 braucht nur den Kernel.

| Gruppe | Welle 1 | Welle 2 | Welle 3 | Welle 4 |
|---|---|---|---|---|
| Seite und Inhalt | [inhalte](module/inhalte.md), [web-kit](module/web-kit.md), [kontakt](module/kontakt.md), [newsletter](module/newsletter.md) | | | |
| Verkaufen | [zahlung](module/zahlung.md), [rechnungen](module/rechnungen.md), [guthaben](module/guthaben.md) | [katalog](module/katalog.md) | [bestellung](module/bestellung.md), [bewertungen](module/bewertungen.md) | [reklamation](module/reklamation.md) |
| Community | [profil](module/profil.md), [benachrichtigungen](module/benachrichtigungen.md), [moderation](module/moderation.md), [support](module/support.md), [orte](module/orte.md) | [chat](module/chat.md), [matching](module/matching.md), [board](module/board.md), [orgs](module/orgs.md), [spiele](module/spiele.md) | | |
| Arbeit und Automatisierung | [medien](module/medien.md), [llm](module/llm.md), [kalender](module/kalender.md), [termine](module/termine.md), [suche](module/suche.md) | [automation](module/automation.md) | [mail-eingang](module/mail-eingang.md), [auftraege](module/auftraege.md) | |
| Arbeit und Automatisierung | [medien](module/medien.md), [upload](module/upload.md), [virenscan](module/virenscan.md), [llm](module/llm.md), [kalender](module/kalender.md), [suche](module/suche.md) | [automation](module/automation.md), [belege](module/belege.md), [wissen](module/wissen.md), [mitglieder](module/mitglieder.md) | [mail-eingang](module/mail-eingang.md), [auftraege](module/auftraege.md) | |
| Owner | | [studio](module/studio.md) | | |

### Betrieb (außerhalb der App)

[backup](betrieb/backup.md), [monitoring](betrieb/monitoring.md), [updates](betrieb/updates.md): ✓ gebaut (#50–#60, `packages/betrieb`, Anleitung `docs/betrieb.md`). Offen: Missbrauchsmeldung an `llm` anbinden. CI-Matrix: k14/3 ✓.

### Umstellung der Mandanten

| Nr | Handoff | wartet auf |
|---|---|---|
| u01 | [S2: halde, kern, zirbn](umstellung/u01-s2.md) | Kernel, Frontend, Module Seite + Verkaufen (ohne rechnungen) |
| u02 | [S3: maschenwerk](umstellung/u02-s3.md) | wie u01 + rechnungen, reklamation, bewertungen |
| u03 | [S4: kiez, campus-match](umstellung/u03-s4.md) | Kernel, Frontend, Community-Module |
| u04 | [S1 + alte Skelette löschen](umstellung/u04-s1-aufraeumen.md) | u01–u03 grün |

## Reihenfolge und Threads

1. **Kernel-Basis, ein Thread, nacheinander:** k00 → k01 → k02 → k04 → k03. Ohne Manifest und Host kann kein Modul gebaut werden.
2. **Danach parallel:**
   - Thread **Konto + DSGVO:** k05 → k06, k07, k09, k11
   - Thread **Plattform:** k08, k10, k12, k13, k14
   - Thread **Frontend:** f01 → f02
   - Thread **Betrieb:** backup, monitoring, updates (unabhängig vom Kernel)
3. **Module, sobald k05 und f01 stehen**, je Gruppe ein Thread, Wellen der Reihe nach:
   - Thread **Seite:** inhalte, web-kit, kontakt, newsletter, später studio
   - Thread **Verkaufen:** zahlung, rechnungen, guthaben → katalog (nach medien) → bestellung, bewertungen → reklamation
   - Thread **Community:** profil, benachrichtigungen, moderation, support, orte → chat, matching, board, orgs, spiele (nach guthaben)
   - Thread **Arbeit:** medien zuerst (katalog, inhalte, profil nutzen es), llm, kalender, suche → automation → mail-eingang, auftraege
4. **Umstellung:** u01 → u02 → u03, dann u04.

## Arbeitsweise je Handoff

- Ein logischer Schritt = ein PR, PRs eines Handoffs als Stack.
- Pro PR: `npm run typecheck && npm test` grün. CI in myWebLib startet zurzeit nicht (GitHub-Billing), daher lokal belegen und Ausgabe in den PR-Text.
- Review gegen den Handoff, Findings als neue Commits. Gemergt wird nach Prüfung durch Claude, Squash.
- `docs/build-log.md` und die `AGENTS.md` des Moduls im selben PR.
- Scheitert ein Schritt: stoppen und melden.

## Offene Punkte

1. **Ports** zwischen Modulen sind ein Vorschlag (manifest.md), im Chat nicht entschieden.
2. **Wo läuft das LLM?** Pro Mandant (Nachr. 20), aber nicht im Mandanten-Stack, weil der RAM nicht reicht (umbau-konzept). Eigener Host pro Mandant?
3. **Was soll der Owner im studio können?** Vorschlag aus Nachr. 43 bestätigen.
4. **Rechtliches vor Verkauf:** Rechnungs-Pflichtangaben und E-Rechnung, Aufbewahrungsfristen, AI Act Anhang III Nr. 4 und ArbVG § 96/96a für `auftraege`, AI Act Art. 50 für Chatbots.
5. **PostGIS** (`orte`) braucht `CREATE EXTENSION`, das darf die Modul-Rolle nicht. Weg (Saos, A6): `sql/superuser.sql` im Modul, einmalig als Superuser ausgeführt (siehe `packages/kernel/AGENTS.md`, [wissen](module/wissen.md)); `orte` selbst ist noch nicht umgestellt.
6. Namensregel für Module ändert sich gegenüber #45 (Bindestrich statt Unterstrich), umgesetzt in k02.

## Erzeugt

`module/`, `verbindungen.md` und `beispiele.md` sind aus einem Datensatz erzeugt. Dabei wurde geprüft: jeder genannte Pfad existiert in myWebLib, jedes Snippet existiert in Reusable (Stand `main` nach #42), jedes gehörte Event hat einen Sender, Rechte und Events tragen das Modul-Präfix, `braucht` hat keinen Zyklus.
