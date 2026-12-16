# myWebLib – Übersicht

Bibliothek für Kundenseiten, Shops und Webapps: ein kleiner **Kernel** mit **Modulen** (je Kunde per `tenant.json` gewählt) und ein Frontend-Baukasten. Ziel ist, dass jeder Beispielkunde nur noch aus Kernel + Modulen läuft und die alten Skelette gelöscht werden ([Ziel](plan/ziel-kernel.md)).

Stand 2026-12-16, nach Welle 4b: 35 Module, alle `live` und gemessen. Alle 9 Beispielkunden laufen auf dem Kernel (S1: werkraum, pizzeria, verdealbero; S2: halde, kern, zirbn; S3: maschenwerk; S4: kiez, campus-match). Offen: das Löschen der Skelette (U-loeschen). Werte in [`katalog.json`](../katalog.json).

## Loslegen

```sh
npm ci
npm test                      # baut packages/ und testet alles (DB-Tests nur mit KERNEL_TEST_PG)
npm run typecheck
npm run katalog               # baut packages/ und module/, schreibt katalog.json
# Kernel ohne Postgres probestarten (prüft Config, zeigt Module):
NODE_ENV=development KERNEL_ALTCHA_SCHLUESSEL=$(openssl rand -hex 32) node bin/kernel-start.mjs --tenant docs/kernel/beispiele/halde.json --ohne-db
KERNEL_TEST_PG=postgres://… npm run messen   # Hardwarebedarf je Modul + Katalog, nur gegen eine Test-Postgres
node bin/mylib.mjs check pizzeria && node bin/mylib.mjs up pizzeria && node bin/mylib.mjs smoke pizzeria   # Kernel-Kunde mit Static Export
```

Mit Datenbank starten (Bauen, `init.sql`, Umgebung): [starten.md](starten.md). Kunden anlegen und prüfen: [AGENTS.md](../AGENTS.md). Alte Skelett-Stacks (bis U-loeschen): [einstieg.md](einstieg.md).

## Aufbau

| Teil | Was | Link |
|---|---|---|
| `packages/kernel` | Lädt Module, migriert ihre Schemas, HTTP, Konto, DSGVO, Events/Queue, Mail, Theme, Smoke. | [AGENTS](../packages/kernel/AGENTS.md), [Vertrag](kernel/manifest.md) |
| `packages/web` | Frontend für alle Mandanten: Router, Atome, Block-Registry, Layouts, Static Export (U-s1), App für Kernel-Kunden `app/` (U-s4). | [AGENTS](../packages/web/AGENTS.md), [f02](kernel/frontend/f02-baukasten.md) |
| `packages/core`, `payment`, `mail`, `betrieb` | Steckbrief-Schema; Stripe/Testkasse; alte Mails (abgelöst); Backup, Monitoring, Updates, Compose/Caddy für Kernel-Kunden (`betrieb/kernel`). | [core](../packages/core/AGENTS.md), [betrieb](../packages/betrieb/AGENTS.md) |
| Module: Seiten | inhalte, medien, upload, virenscan, web-kit, studio, suche | [Specs](kernel/module/) |
| Module: Kontakt | kontakt, newsletter, support, benachrichtigungen, chat, mail-eingang (Postfach per IMAP lesen, einstufen, Antwort nur nach Freigabe) | [mail-eingang](kernel/module/mail-eingang.md) |
| Module: Geld | zahlung, rechnungen, guthaben, mitglieder, belege | [Specs](kernel/module/) |
| Module: Shop | katalog (Produktseiten per SSR mit Kopf, Fuß, Kaufen-Formular), bestellung (Warenkorb, Checkout, Rabatte, Versand), bewertungen, reklamation (Fälle zum Bestell-Link, Erstattung über zahlung) | [bestellung](kernel/module/bestellung.md), [reklamation](kernel/module/reklamation.md) |
| Module: Termine, Arbeit | termine, kalender, auftraege (einstufen über automation, Zuweisung an Personen nach Regeln, ohne KI) | [auftraege](kernel/module/auftraege.md) |
| Module: Community | profil, moderation, board, matching, orgs, orte, spiele | [Specs](kernel/module/) |
| Module: KI | llm, wissen, automation (Einstufen über den llm-Port, mit Feedback-Schleife); belege nutzt ebenfalls ein lokales Modell | [wissen](kernel/module/wissen.md), [automation](kernel/module/automation.md) |
| `skeletons/` | Alte Stacks S2, S3 Shop, S4 Community; kein Beispielkunde braucht sie mehr, gelöscht wird mit U-loeschen. | [u04](kernel/umstellung/u04-s1-aufraeumen.md) |
| `clients/` | 9 Beispielkunden, nur Daten: `tenant.json`, `inhalte/`, `rechtstexte/`; alte Dateien (`client.json`, `site.json`, …) bleiben bis Saos' Ja. | [Regeln](../AGENTS.md) |
| `bin/` | `mylib.mjs` (leitet Kernel-Kunden an `mylib-kernel.mjs`), `kernel-start.mjs`, `kernel-export.mjs`, Umzüge `s2-umstellen.mjs`/`s3-umstellen.mjs`/`umzug-s4.mjs`, `messen*.mjs`, `katalog.mjs`, Backup-/Update-Skripte. | [starten](starten.md) |
| `webLab/` | Wissen und Helfer zum Kopieren in Seiten (Checkliste, Design, Rechtstexte, Smoke), keine Abhängigkeit. | [README](../webLab/README.md) |

## ⚠ Besonderheiten

- **Eine Postgres-Instanz pro Kunde und pro Testlauf:** Modul-Rollen heißen wie das Modul und gelten instanzweit. → [Kernel DB](../packages/kernel/AGENTS.md#db-srcdb-db)
- **pgvector und PostGIS** kommen nicht über den Migrator, sondern einmal als Superuser per `sql/superuser.sql`. → [Kernel DB](../packages/kernel/AGENTS.md#db-srcdb-db)
- **orte braucht PostGIS** (GPL, freigegebene Ausnahme nur als DB-Extension), die Test-Instanz braucht pgvector und PostGIS (lokal `localhost/mylib-test-pg:16`); ohne PostGIS scheitern DB-Tests und `messen` für orte. → [Testumgebung](plan/ziel-kernel.md#testumgebung)
- **`npm run messen` löscht `messen_*`-Datenbanken:** nur gegen eine Test-Postgres laufen lassen. → [README](../README.md#aufbau)
- **Module mit Pflicht-Config oder Secret starten im Messlauf nur mit Eintrag in `KONFIG`/`SECRETS`** von `bin/messen.mjs` (heute automation, bestellung, mail-eingang), und jedes Manifest braucht ein `bedarf`-Objekt, sonst brechen `messen` und `katalog` ab. → [messen.mjs](../bin/messen.mjs)
- **Events tragen nur IDs:** wer Text braucht, holt ihn per Port (automation: `automation.ausloesen` statt Hörer auf mail-eingang, sonst Zyklus). → [automation](kernel/module/automation.md)
- **Event-Tests warten auf ihr Event:** wer im Test ein Event auslöst, wartet darauf (`warte(...)`) oder zählt nur Events der eigenen ID, sonst landet es über die Queue im nächsten Test (so war bestellung zeitweise 59/60). → [N-bestellung](plan/status/N-bestellung.md)
- **Kein Modul importiert ein anderes** (Strukturtest); Austausch nur über Port, Event oder Snapshot. → [Regeln](kernel/manifest.md#regeln)
- **reklamation nimmt keine Fälle an, solange `fristTage` `null` ist** (409 `nicht_eingerichtet`), und der Bestell-Link (`bestellung.linkTage`) muss mindestens so lange gelten. → [reklamation](../module/reklamation/AGENTS.md)
- **mail-eingang:** der Smoke öffnet das Postfach, ohne erreichbaren IMAP-Server ist er rot (im Messlauf 503); Antworten gehen von `KERNEL_MAIL_VON`, ohne Threading. → [N-mail-eingang](plan/status/N-mail-eingang.md), [Messung](plan/messung.md)
- **Saos-Werte bleiben `null`** (Preise, Schwellen, Fristen, Bankformate), nie erfinden. → [Entscheidungen](plan/ziel-kernel.md#entscheidungen-saos-2026-12-16)
- **CI läuft nicht** (Actions-Abrechnung): geprüft wird lokal, Beleg im PR. → [Ziel](plan/ziel-kernel.md#entscheidungen-saos-2026-12-16)
- **`mylib check|up|smoke` kennt nur Kunden mit Static Export** (Modul `inhalte`); kiez und campus-match brechen dort ab und starten von Hand mit `kernel-start` + `packages/web/app`. → [U-s4](plan/status/U-s4.md#offen), [starten](starten.md#s4-kunden-kiez-und-campus-match-auf-dem-kernel-u-s4)
- **Zwei App-Einstiege in `packages/web`:** `starteApp` (U-s2) und `app/` (U-s4), `/konto/anmelden` gibt es zweimal; Zusammenführen ist offen. → [U-s4](plan/status/U-s4.md#offen)
- **S2-Kasse bleibt `nicht_eingerichtet` (409),** bis Saos Steuersätze und Versandarten setzt; `s2-umstellen.mjs daten` überspringt den Katalog ohne `--steuersatz`. → [U-s2](plan/status/U-s2.md#offen--blocker), [starten](starten.md#s2-kunden-auf-dem-kernel-u-s2)
- **maschenwerk (Kleinunternehmer):** rechnungen druckt USt je Satz und kennt keinen Hinweis „keine USt“, Steuersätze sind `null`; rechtlich offen. → [U-s3](plan/status/U-s3.md#offen--blocker)
- **Die Rechnung entsteht asynchron nach „bezahlt“**: wer sie prüft, lädt neu, bis der Rechnungs-Link da ist (Browser-Abnahme). → [U-s3](plan/status/U-s3.md#abnahme-lokal)
- **`client.json` der umgestellten Kunden bleibt liegen,** bis Saos das Löschen freigibt; die alte CI-Schleife baut daraus weiter das S2-Skelett, den Static Export baut CI nicht. → [U-s1](plan/status/U-s1.md#offen)
- **podman:** `MYLIB_DOCKER=podman` (die CLI setzt dann `BUILDAH_FORMAT=docker`, sonst fehlt das HEALTHCHECK). → [U-s1](plan/status/U-s1.md)
- **`packages/mail` ist abgelöst:** neue Module nutzen `ctx.mail`. → [mail](../packages/mail/AGENTS.md)
- **Lizenzen:** nur MIT, Apache-2.0, BSD, ISC; Copyleft nur nach Rückfrage. → [Regeln](../AGENTS.md#grundregeln)

## Wo steht was

- Plan und Merge-Reihenfolge: [ziel-kernel.md](plan/ziel-kernel.md); Stand je Paket: [plan/status/](plan/status/)
- Kernel-Entscheidungen und Teile: [kernel/README.md](kernel/README.md); Modul-Vertrag: [manifest.md](kernel/manifest.md)
- Spec je Modul: [kernel/module/](kernel/module/); Umstellung der Kunden: [kernel/umstellung/](kernel/umstellung/)
- Messwerte: [plan/messung.md](plan/messung.md); Betrieb: [betrieb.md](betrieb.md); Verlauf: [build-log.md](build-log.md)
