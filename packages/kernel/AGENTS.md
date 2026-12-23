# @mylib/kernel

Lädt Module, prüft ihre Abhängigkeiten, migriert ihre Schemas und startet sie in fester Reihenfolge. Plan: `docs/kernel/README.md`, nächster Handoff `docs/kernel/kernel/k02-manifest-loader.md`.

Stand: Loader, Migrator, DB-Zugang pro Modul, HTTP-Host (k01), Manifest und Start (k02), Events/Queue/Cron (k04), Ablaufplan (k03). Konto + DSGVO: Konto fertig (k05: Nutzer, Sitzungen, Login, Setup, Rollen, TOTP, Passkeys, Admin), DSGVO fertig (k06: Einwilligungen, Export, Löschen, Verzeichnis), Audit-Log fertig (k07: Tabelle, ctx.audit, Admin-Ansicht), Systemeinstellungen fertig (k09: Whitelist, API, Admin-Seite), Rechtstexte fertig (k11: Versionen, Zustimmung, Seiten). Plattform: Smoke-Runner (k14/1), Strukturtests (k14/2), Smoke-Matrix (k14/3), Lastabwurf/Schotten/Fehlerbremse (k13/1), Altcha + Rate-Limit (k13/2), Webhooks (k13/3) + SSRF-Schutz, Theme-CSS (k12/1), Texte (k12/2), Kontrast (k12/3), Mail-Outbox (k10/1), Mail-Layout (k10/2), Mail-Anhänge, Echtzeit-SSE (k08/1), ctx.echtzeit (k08/2), Admin-Alarme (k08/3).

## Manifest und Start (`src/manifest.ts`, `src/kernel.ts`, Handoff k02)
- Ein Modul exportiert `defineModul({...})`, Felder und Regeln: `docs/kernel/manifest.md`. `pruefeManifest(m)` liefert alle Fehler als Zeilen.
- Name `^[a-z][a-z0-9-]{1,30}$`; Schema und DB-Rolle = `schemaName(name)` (`-` → `_`). Reserviert: `kernel*`, `pg-*`, `public`, `postgres`, `information_schema`.
- Rechte und gesendete Events beginnen mit `<name>.`. Bei `daten` ≠ `"keine"` sind `export` und `loeschen` Pflicht. Ohne `daten` lädt das Modul nicht.
- `ladeKernel({ manifeste, tenant, env, db? })`: prüft Manifeste und `tenant.json` (`{ "module": { "<name>": {config} } }`), sortiert (Loader), prüft Config gegen `config` (ohne Schema: leeres strict-Objekt) und `secrets` gegen die Umgebung, migriert (nur mit `db`), baut `ctx` und hängt Routen ein. Routen nur unter `/api/<name>` oder `/<name>`, Rechte nur aus `rechte`. Sammelt alle Fehler und wirft einen `KernelStartFehler`.
- Den Host baut die App: `erstelleHost({ router: kernel.router, … })`.

## Konto (`src/konto/`, `db/konto/`, Handoff k05)
- Gebaut als Modul `konto` (eigenes Schema und Rolle, Events `konto.angelegt`/`konto.geloescht`). `ladeKernel` lädt es immer und zuerst; ein fremdes Modul namens `konto` lädt nicht. Config optional unter `tenant.module.konto` (`registrierung` aus, `standardRollen` leer: Rollen für neu registrierte Konten, unbekannte → Warnung und keine Rolle, `hibp` an, `sitzungTage` 14, `cookieUnsicher` aus). Module dürfen `konto` in `braucht` nennen.
- Sitzung: Cookie `mylib_sitzung` (HttpOnly, SameSite=Lax, Secure) mit 32-Byte-Zufallstoken, in `konto.sitzungen` nur dessen SHA-256. Kein JWT: Abmelden wirkt sofort. Abgelaufene löscht der Job `sitzungen-aufraeumen` (03:17).
- Host verdrahten: `erstelleHost({ router: kernel.router, authentifiziere: kernel.authentifiziere })`.
- Passwort: scrypt N=2^15 aus `node:crypto`, Format `scrypt$N$salt$hash`. Unbekannte Mail rechnet einen Dummy-Hash (gleich schnell, gleiche Meldung). Registrierung: Hash zuerst, gleiche Antwort 202 für neu und vorhanden, HIBP fail-open mit 2 s Timeout.
- Routen: `POST /api/konto/anmelden`, `POST /api/konto/abmelden`, `GET /api/konto/ich` (401 ohne Sitzung, liefert Rechte), `POST /api/konto/registrieren`, `POST /api/konto/setup`.
- Rollen (`konto.rollen`, `konto.nutzer_rollen`): Bündel von Rechten aus den Manifesten. `authentifiziere` lädt Sitzung + Rechte in einer Abfrage; Rechte ohne aktives Modul fallen weg. Rolle `owner` hat immer alle Rechte (`kernel.rechte`), ihr `rechte`-Feld bleibt leer (CHECK).
- Setup: `kontoModul({ env, alleRechte })` liest `SETUP_TOKEN` aus der Kernel-Umgebung (kein Pflicht-Secret: ohne bleibt `/setup` zu). Header `x-setup-token`, Vergleich über SHA-256 + `timingSafeEqual`. Gibt es einen Owner, 403. Zwei gleichzeitige Setups: `pg_advisory_xact_lock`. Nach 10 falschen Tokens zu bis zum Neustart (global, weil hinter Caddy jede IP gleich ist). Löscht der letzte Owner sein Konto, ist Setup wieder offen.
- TOTP (`src/konto/totp.ts`, RFC 6238 ohne Abhängigkeit, ±1 Schritt): `POST /api/konto/totp/einrichten` → `{ secret, uri }` (unbestätigt), `…/bestaetigen { code }` → 10 Backup-Codes (nur einmal im Klartext, in der DB SHA-256), `…/abschalten { passwort, code }`. Jeder Code gilt einmal (`letzter_schritt` per bedingtem UPDATE), Backup-Code wird im selben UPDATE entfernt.
- Login mit bestätigtem TOTP: `anmelden` liefert `{ zweiterFaktor: true, ticket }` statt Cookie; `POST /api/konto/anmelden/zweiter-faktor { ticket, code }` (TOTP oder Backup) setzt die Sitzung. Ticket: 5 Minuten, 5 Versuche (auch der richtige zählt).
- Grenze: das TOTP-Secret liegt im Klartext in `konto.totp` (nur Rolle `konto` liest es). Verschlüsseln braucht einen Schlüssel außerhalb der DB; kommt, wenn es einen Kernel-Schlüssel gibt.
- Passkeys (`src/konto/passkeys.ts`, @simplewebauthn/server 14.1.0): nur mit `tenant.module.konto.passkeys = { rpId, origin, rpName? }`, sonst 404. `POST /api/konto/passkeys/registrieren/optionen` + `…/registrieren { antwort, name? }` (angemeldet), `…/anmelden/optionen` + `…/anmelden { antwort }` (ohne Namen, setzt Sitzung, ersetzt Passwort und TOTP, darum `userVerification: required`), `GET /api/konto/passkeys`, `DELETE /api/konto/passkeys/:id`. Challenge in `konto.webauthn_challenges`: einmal, 5 min, je Zweck, beim Registrieren an den Nutzer gebunden. WebAuthn-Nutzer-ID zufällig (`nutzer.webauthn_id`), nicht die Mail.
- Tests der Passkeys laufen mit `src/konto/test-authenticator.ts` (Software-Authenticator ES256, Attestation none) gegen die echte Prüfung der Bibliothek; ein echtes Gerät/Browser ist nicht getestet.
- Admin (`src/konto/admin.ts`, Recht `konto.admin`, nur API): `GET/POST /api/konto/admin/nutzer` (Liste mit `?suche=`, anlegen), `PUT …/nutzer/:id/rollen { rollen, grund }`, `POST …/nutzer/:id/sperren|entsperren { grund }`, `GET /api/konto/admin/rollen` (Rollen + vergebbare Rechte), `PUT|DELETE …/rollen/:name`. Aussperr-Schutz: `owner` vergibt und nimmt nur ein Owner, der letzte Owner bleibt (Advisory-Lock), Owner und sich selbst nicht sperren, Rolle `owner` nicht ändern/löschen, nur Rechte aktiver Module. Eingriffe gehen ins Audit-Log (k07, gleiche tx) und ins Modul-Log (`konto.admin: …`).
- Sperren: `nutzer.gesperrt` + Grund, löscht alle Sitzungen und Tickets; `neueSitzung` legt für Gesperrte keine an (gleiche Meldung wie falsches Passwort), `authentifiziere` ignoriert sie.
- Login-Drossel (Route `rate`, k13): anmelden, zweiter Faktor, Passkey-Anmelden je `anmeldungenProViertelstunde`, Registrieren und Setup ebenfalls gedrosselt. Im Speicher je Host-Prozess.
- Noch nicht: Bestätigungs-/Hinweismail (k10), Admin-Seiten (Frontend).

## DSGVO (`src/dsgvo/`, `db/dsgvo/`, Handoff k06)
- Kernel-Modul `dsgvo` (eigenes Schema/Rolle), immer geladen nach `konto`. Testrollen `konto`, `dsgvo` legt `testDb` selbst an.
- `dsgvoModul({ module })` bekommt die geladenen Module (Getter), um deren `export`/`loeschen` zu rufen.
- Einwilligungen: `konto`-unabhängige Tabelle `dsgvo.einwilligungen` (nutzer_id, zweck, version, erteilt, zeit), nur anhängen (Rolle hat kein UPDATE). `GET /api/dsgvo/einwilligungen` = neueste Zeile je Zweck, `POST { zweck, version, erteilt }` (angemeldet).
- Export (Art. 15): `POST /api/dsgvo/export` (angemeldet, gedrosselt) legt einen Auftrag an und schickt Job `export`; ein wartender je Nutzer. Der Job ruft `export(personId, ctx)` jedes Moduls mit Personendaten (Startreihenfolge) und packt `LIESMICH.txt` + `<modul>.json` in ein ZIP (`src/dsgvo/zip.ts`, Deflate, ohne Paket). `GET /api/dsgvo/export` (Liste), `GET /api/dsgvo/export/:id` (ZIP, nur eigener, 7 Tage). Job `exporte-aufraeumen` 03:37. Mail mit Link fehlt bis k10.
- Löschen (Art. 17): `POST /api/dsgvo/loeschen { bestaetigen: true, passwort? }` (Passwort Pflicht, wenn das Konto eins hat; geprüft über `konto`). Job `loeschen` ruft `loeschen(personId, ctx)` aller Module mit Personendaten in **umgekehrter** Startreihenfolge, `konto` zuletzt (sendet `konto.geloescht`). Fehler → in `dsgvo.loeschauftraege.fehler`, pg-boss wiederholt (5×): jedes `loeschen` muss idempotent sein. `aufbewahrung: "gesetzlich"` heißt: das Modul pseudonymisiert/sperrt selbst. Der Auftrag (nur `nutzer_id`) bleibt 3 Jahre als Nachweis.
- Verarbeitungsverzeichnis (Art. 30, `src/dsgvo/verzeichnis.ts`): `kernel.verarbeitungsverzeichnis` ({ eintraege, markdown }) aus den `daten`-Blöcken, `GET /api/kernel/verarbeitungsverzeichnis` (Recht `kernel.admin`). Verantwortlicher/Empfänger/Drittländer stehen nicht im Manifest: kommen mit k11 aus dem Mandanten.
- Rechtstexte (`src/dsgvo/rechtstexte.ts`, `db/dsgvo/004.sql`, k11): `dsgvo.rechtstexte` (art `impressum|datenschutz|agb`, version, sprache, titel, inhalt Markdown, zustimmung, gueltig_ab), nur INSERT: eine Fassung ändert sich nie, Änderung = neue Version. Gültig je Art = jüngstes `gueltig_ab <= now()` (künftige = angekündigt). Alle Sprachen einer Version teilen `zustimmung` und `gueltig_ab`. Wer veröffentlicht hat, steht nur im Audit (`rechtstext_veroeffentlicht`).
- Routen: `GET /api/dsgvo/rechtstexte/:art?sprache=de` (öffentlich, 404 mit `details.sprachen` statt Rückfall-Sprache), `GET …/:art/versionen`, `POST /api/dsgvo/rechtstexte` (Recht `dsgvo.rechtstexte`; Standard `zustimmung` nur bei AGB, `gueltigAb` nicht rückwirkend).
- Zustimmung = Zeile in `einwilligungen` mit `zweck` = art und der Version. `GET /api/dsgvo/zustimmung` → `{ offen: [{ art, version }] }` (gültige Versionen mit `zustimmung`, deren letzte Einwilligung nicht genau diese erteilt), `POST { art, version }` nur für die gültige Version. Neue AGB-Version → wieder offen. Hinweis im Frontend: `ZustimmungsHinweis` in `@mylib/web`; ob etwas ohne Zustimmung gesperrt ist, entscheidet das jeweilige Modul.
- Seiten (`src/dsgvo/rechtsseite.ts`, k11/2): `GET /dsgvo/impressum|datenschutz|agb?sprache=xx` liefert fertiges HTML (ohne JS lesbar, `lang`, `hreflang`-Links und Umschalter für die Sprachen der Fassung, CSP `default-src 'none'`, 5 min Cache). Ohne `sprache` Deutsch, sonst die erste vorhandene; fehlende Sprache → 404. Inhalt: Markdown-Untermenge (`#`→h2, `##`→h3, Listen, `**fett**`, Links nur https/mailto/tel/Pfad), alles escapt, kein rohes HTML. Datenschutz hängt den Auszug aus dem Verarbeitungsverzeichnis an (Bereich, Zweck, Daten, Speicherdauer). Feste Beschriftungen de/en, andere Sprachen englisch. CSS `/dsgvo/rechtsseite.css` nur mit Tokens. Caddy muss `/dsgvo/*` an den Kernel geben.

## Audit (`db/kernel/004.sql`, `ctx.audit`, Handoff k07)
- `kernel.audit` (zeit, modul, akteur, aktion, ziel, grund, details): append-only per Trigger, UPDATE/DELETE/TRUNCATE werfen auch für den Eigentümer.
- Module schreiben nur über `ctx.audit.log(c, { aktion, ziel?, grund?, details? })` in ihrer tx (aus `ctx.db.tx`): Rollback nimmt die Zeile mit, scheitert das Schreiben, scheitert die Aktion. Dahinter `kernel.audit_log()` (SECURITY DEFINER): `modul` = session_user, `akteur` = userId der tx, nicht vom Aufrufer wählbar. Module lesen das Audit nicht (kein SELECT).
- `aktion` mit Ergebnis (`reset_gesendet`/`reset_fehlgeschlagen`), `^[a-z][a-z0-9_]*$`. Keine Geheimnisse in `details`.
- Konto schreibt: `owner_eingerichtet`, `nutzer_angelegt`, `rollen_geaendert`, `gesperrt`, `entsperrt` (mit Grund), `rolle_gesetzt`, `rolle_geloescht`.
- Ansicht (`src/audit.ts`): `GET /api/kernel/audit` (Recht `kernel.admin`), liest als `mylib_kernel` (eigener Pool, max 2). Filter `modul` (Name oder Rolle), `aktion`, `akteur`, `ziel`, `von`/`bis` (ISO mit Zone), neueste zuerst, `limit` 1–200 (50), Blättern mit `vor=<weiter>`. Antwort `{ eintraege, weiter }`. Seite: `/admin/kernel/audit` in `@mylib/web`.
- Grenze: `akteur` kommt aus `app.user_id` der tx; ein Modul könnte ihn setzen (siehe Grenzen). `modul` ist sicher (session_user).
- DSGVO: `akteur`/`ziel` bleiben nach einer Kontolöschung als ID stehen (Nachweis, berechtigtes Interesse), ohne Namen/Mail.

## Systemeinstellungen (`src/einstellungen.ts`, `db/kernel/005.sql`, Handoff k09)
- Manifest `laufzeit: ["feld", …]`: oberste Felder von `config` (muss `z.object` sein), die der Owner zur Laufzeit ändern darf. Alles andere bleibt bei `tenant.json`. Unbekanntes Feld → Manifest ungültig.
- Gespeichert wird nur die Abweichung in `kernel.einstellungen` (modul, feld, wert jsonb); nur `mylib_kernel` liest/schreibt. `ctx.config` bleibt die Config aus `tenant.json`; `await ctx.einstellungen.lesen()` = tenant.json + Abweichungen, wieder durchs config-Schema. Passt eine gespeicherte Abweichung nicht mehr (Schema nach Update strenger) → Warnung im Log, tenant.json gilt.
- Cache im Prozess, nach eigenem Schreiben sofort frisch, andere Prozesse spätestens nach 30 s.
- API (Recht `kernel.admin`): `GET /api/kernel/einstellungen` (je Modul mit `laufzeit`: Feld, wirksamer Wert, `ueberschrieben`, JSON-Schema fürs Formular), `PUT /api/kernel/einstellungen/:modul { werte, grund? }` (Feld außerhalb der Whitelist → 400, Wert gegen Schema → 400 mit `details[].pfad`; gespeichert wird der geparste Wert), `DELETE …/:modul/:feld` (zurück auf tenant.json). Jede Änderung → Audit `einstellung_geaendert` (modul `mylib_kernel`, ziel = Modul, details alt/neu) in derselben tx.
- Seite: `/admin/kernel/einstellungen` in `@mylib/web` (`src/kernel-admin.tsx`).

## Ablaufplan (`src/ablaufplan.ts`, Handoff k03)
- `ladeKernel` erzeugt `kernel.ablaufplan` ({ markdown, mermaid }) aus den geladenen Modulen: Startreihenfolge mit Grund, Rechte, Routen, Jobs, Secrets, Event-Fluss (ohne Hörer / ohne Sender markiert), Personendaten, Graph.
- `GET /api/kernel/ablaufplan` mit Recht `kernel.admin` (steht immer in `kernel.rechte`). Mit `ablaufplanDatei` auch als Datei.
- Admin-Seite im Frontend: `kernelAdmin` in `@mylib/web` (`/admin/kernel/ablaufplan`).

## UI fürs Frontend (`src/ui.ts`, Handoff f01)
- `GET /api/kernel/ui` (öffentlich): aktive Module mit `seiten/admin/bloecke/layouts` (ja/nein), Navigation gefiltert nach den Rechten des Nutzers, `angemeldet`, `rechte` des Nutzers. Nur Anzeige: geprüft wird an den API-Routen.
- `tenant.json` `layout` (optional, f02): `<modul>.<name>`, Modul aktiv und mit `ui.layouts`, sonst startet der Kernel nicht. Steht dann als `layout` in `/api/kernel/ui`; den Namen selbst prüft das Frontend (Fallback Standard-Layout).

## Events, Queue, Cron (`src/queue.ts`, `db/kernel/002.sql`, Handoff k04)
- pg-boss 12 im Schema `kernel_queue` (legt `db/init.sql` an, gehört `mylib_kernel`; pg-boss mit `createSchema: false`). Kein Redis.
- Senden: `ctx.events.senden(c, name, daten)` mit dem Client aus `ctx.db.tx`. Prüft Name (`events.sendet`) und Daten (zod), dann `kernel.sende_event()` → `kernel.outbox` in derselben tx. Die Funktion lässt nur Events mit dem Präfix der eigenen Rolle zu (`session_user`).
- Verteilen: der Kernel (als `mylib_kernel`) löscht Outbox-Zeilen und legt je Hörer einen Job `ev.<hoerer>.<event>` an, in einer tx (pg-boss `send` mit `db`). Ausgelöst per `LISTEN kernel_outbox`, alle 5 s als Netz.
- Zustellung und Jobs: mindestens einmal. Handler müssen idempotent sein. Nach 5 (Events) bzw. `versuche` (Jobs) Fehlversuchen landet der Job in `kernel.tot`.
- Jobs: `jobs: { name: { handler, cron?, policy?, versuche? } }`, Queue `job.<modul>.<name>`. `schluessel` verhindert Doppel nur mit policy `short`/`singleton`/`stately`. Cron ohne Angabe in Europe/Vienna.
- pg-boss ist nur als ESM verfügbar: Typen per `import type … with { "resolution-mode": "import" }`, geladen per `await import()`.

## Smoke (`src/smoke.ts`, `src/smoke-cli.ts`, Handoff k14)
- `kernel.smoke(timeoutMs?)` führt `smoke(ctx)` aller aktiven Module in Startreihenfolge aus, je Modul höchstens 10 s. Ein Fehler oder Timeout = rot, die anderen laufen trotzdem.
- `POST /api/kernel/smoke` (Recht `kernel.admin`): 200 grün, 503 rot, Körper = Bericht.
- `npm run smoke -- --tenant <slug|pfad> --module <datei> [--ohne-db] [--timeout ms]`: lädt den Kernel wie die App, aber mit `queue: false` (keine Worker, kein Cron), führt alle Smokes aus. Exit 0 grün, 1 rot, 2 Aufruf/Start kaputt. `<slug>` → `clients/<slug>/tenant.json`. `--module` exportiert `manifeste` (Array). DB aus `KERNEL_MIGRATOR_URL`, `KERNEL_MODUL_URL`, `KERNEL_URL`, `KERNEL_DB_MODULE_SECRET`; der Lauf migriert wie ein Start.
- Matrix (k14/3): `bin/smoke-matrix.sh` baut alles und ruft die CLI für jede `clients/*/tenant.json` mit Schlüssel `module` auf (alte S4-Dateien mit `modules` werden übersprungen), `--module bin/kernel-module.mjs` sammelt alle `module/*/dist`. Ohne DB-Umgebung `--ohne-db`. Läuft im CI-Job `kernel`; zurzeit 0 Kernel-tenant.json (kommen mit u01–u04).
- `struktur.test.ts` prüft zusätzlich das echte `module/`: kein Modul importiert ein anderes.
- App-Start: `bin/kernel-start.mjs --tenant <datei>` (Anleitung `docs/starten.md`). Noch nicht angebunden an `bin/update-welle.sh`/`bin/backup-restore-test.sh`.

## Strukturtests (`src/struktur.ts`, Handoff k14)
- `modulImporte(wurzel)`: `wurzel` hat je Modul einen Ordner. Verstoß = relativer Import, der in einem anderen Modulordner oder außerhalb landet, oder Paket `@mylib/modul-<anderes>`. Erkennt `import/export … from`, `import()`, `require()`, `import "x"`; `node_modules`, `dist` und Punkt-Ordner werden übersprungen. Erkennt keine zusammengesetzten Pfade (`import(a + b)`).
- `fkOhneIndex(client, schemas?)`: Fremdschlüssel, deren Spalten nicht vorne in einem Index stehen (Reihenfolge egal). Ohne `schemas`: alles außer System und `kernel_queue`.
- „Jede Route braucht Recht oder oeffentlich“ erzwingt `Router.add` (k01), kein eigener Test nötig.
- Wo die Modul-Ordner liegen, ist noch nicht festgelegt; der erste Modul-Thread ruft `modulImporte` in seinem Test auf.

## Loader (`src/loader.ts`)
- `resolve(active, found)`: Kahn, Gleichstand alphabetisch, `after` = braucht + aktive nutzt. Fehler als `ModuleError`.

## DB (`src/db/`, `db/`)
- `db/init.sql` einmal als Superuser in der leeren DB: Rollen `mylib_migrator` (CREATEROLE, Eigentümer der DB) und `mylib_kernel`, `public` für niemanden.
- Eine Postgres-Instanz pro Kunde: Modul-Rollen heißen wie das Modul.
- `migrate({ url, moduleSecret, modules })` als `mylib_migrator`: erst `db/kernel/NNN.sql`, dann je Modul Rolle (`LOGIN NOINHERIT`, Passwort = HMAC aus `KERNEL_DB_MODULE_SECRET`, min. 32 Zeichen, bei jedem Start neu gesetzt), Schema, `migrations/NNN.sql` bis zur ersten Lücke.
- LLM-Helfer (`llm.ts`): `llmStructured` (Ollama `/api/chat`, Schema als `format`, Antwort durch zod) und `llmEmbed({ model, input: string[], url? }) → number[][]` (Ollama `POST /api/embed`, `{ embeddings }` per zod, Anzahl muss gleich der Eingaben sein). Beide ohne Eingabetexte in Fehlermeldungen; Standard-URL `OLLAMA_URL` oder localhost:11434.
- Erweiterungen, die nicht „trusted“ sind (pgvector, PostGIS): das Modul bringt `sql/superuser.sql` mit (nur `CREATE EXTENSION IF NOT EXISTS … WITH SCHEMA public`). Das läuft **nicht** über den Migrator, sondern einmalig als Superuser nach `init.sql` (Betrieb: Einrichtungsschritt für gebuchte Module, Tests: `testDb` führt `module/<name>/sql/superuser.sql` aus, nicht für Rollen in `{ fakes }`, also Fake-Module gleichen Namens ohne Migrationen; schlägt es fehl, räumt `testDb` DB und Rollen wieder ab). Die Modul-Migration prüft nur, dass die Erweiterung da ist, und gibt `USAGE` auf `public`.
- Migrationen: erste Zeile `-- Beschreibung`, eine tx pro Datei, `search_path` = Modul-Schema, Tabellen gehören `mylib_migrator`. **Rechte vergibt die Migration selbst** (`GRANT SELECT, INSERT ON x TO <modul>`), sonst hat das Modul keine. Eine angewendete Datei nie ändern (Checksumme), neue Datei anlegen.
- `new ModuleDb({ url, module, moduleSecret })`: Pool als Modul-Rolle. `tx(userId, c => …)` setzt `app.user_id`, lesbar über `kernel.current_user_id()`.

## HTTP (`src/http/`, Handoff k01)
- `node:http`, lauscht nur intern (`starten(port)` bindet 127.0.0.1). TLS und HTTP/2 macht Caddy.
- `Router.add({ methode, pfad, recht | oeffentlich, query?, body?, handler })`. Genau eins von `recht`/`oeffentlich`, sonst Fehler beim Registrieren. Pfade nur aus `a-z0-9._-`-Segmenten und `:name`, keine Regex. Feste Segmente gewinnen gegen Parameter.
- Body nur `application/json` und nur, wenn die Route ein `body`-Schema hat. query/body laufen durch zod; Fehler → 400 mit `details`.
- Datei-Upload: Route `roh: { maxBytes, typen? }` (nur POST/PUT, nicht mit `body`/`webhook`) → `body` ist der ungeparste `Buffer` (leer → 400), Limit `maxBytes` statt `limits.bodyBytes`, Content-Type nicht in `typen` → 415. Den Inhalt prüft das Modul (Magic Bytes).
- Rückgabe: Wert = 200 JSON, `undefined` = 204, `new Antwort(status, body, headers)` für alles andere. Fehler mit `throw new HttpFehler(code, nachricht)`, Codes in `fehler.ts`. Andere Fehler → 500 ohne Details, Stack ins Log.
- Schreibende Anfragen: `Sec-Fetch-Site` muss `same-origin`/`none` sein, sonst muss `Origin` in `erlaubteOrigins` stehen. Ohne beide Header (curl, Webhooks) durch.
- Nie `req.headersDistinct` lesen (Node-Absturz mit Header `__proto__`, März 2026).
- `stoppen()`: keine neuen Verbindungen, laufende bekommen `Connection: close` und werden fertig, dann `beiStopp`-Hooks der Reihe nach. SIGTERM verdrahtet die App, nicht der Host.

## Lastschutz (`src/http/lastschutz.ts`, Handoff k13)
- Route kann `klasse` haben (z. B. `export`, `webhook`), ohne Angabe `standard`. `erstelleHost({ lastschutz: { schotten: { standard: 200, export: 2 } } })`: Schott voll → sofort 503 `ueberlastet` mit `Retry-After: 1` und `Connection: close`, andere Klassen laufen weiter. Klasse ohne Schott → Fehler beim Erstellen des Hosts.
- Lastabwurf: ein Timer misst, wie spät er feuert. Hängt die Event-Loop länger als `maxLagMs` (500), bekommen neue Anfragen 503, bis sie wieder läuft. Geprüft vor Auth und Body.
- `new Fehlerbremse(name, { schwelle: 5, pauseMs: 30000 })`, `aufruf(fn)`: nach `schwelle` Fehlern in Folge sofort 503 statt Timeout, nach der Pause ein Probeaufruf. Für externe Dienste (SMTP, Zahlung, LLM). Pro Prozess im Speicher.

## Formulare (`src/http/formularschutz.ts`, Handoff k13)
- Route `rate: { max, fensterSek }`: je Browser-Adresse, sonst 429 `zu_viele` mit `Retry-After`. Adresse = Socket; ist der Socket lokal (Caddy), der **letzte** `X-Forwarded-For`-Eintrag. Im Speicher, feste Fenster.
- Route `altcha: true`: verlangt Header `X-Altcha` (Base64-JSON der Lösung), jede Lösung gilt einmal, sonst 400 `altcha`. Aufgabe: `GET /api/kernel/altcha` (öffentlich, gedrosselt).
- Schlüssel `KERNEL_ALTCHA_SCHLUESSEL` (min. 32 Zeichen). Fehlt er und eine Route will Altcha → Kernel startet nicht. Die App gibt `kernel.altcha` an `erstelleHost({ altcha })`.
- Format nach Altcha v1 (SHA-256, HMAC, `?expires=` im salt). Mit dem echten Widget noch nicht geprüft.

## Webhooks (`src/http/webhook.ts`, Handoff k13)
- Format nach „Standard Webhooks“: `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA-256(id.zeit.body)>`.
- Eingehend: Route `webhook: standardWebhookPruefer([neu, alt?])`, nur POST. Der Host prüft über die rohen Bytes vor dem JSON-Parsen; falsch, fehlt, älter als 300 s oder dieselbe id nochmal → 400 `signatur`. Fremde Formate (Stripe) bringt das Modul als eigene `webhook`-Funktion mit. Geheimnis min. 32 Zeichen.
- Ausgehend: `sendeWebhook(url, geheimnis, daten, { id })` wirft bei Status ≠ 2xx, Timeout (10 s) oder Redirect: aus einem Job aufrufen, damit pg-boss wiederholt; bei Wiederholung dieselbe `id`.
- SSRF-Schutz in `sendeWebhook`: nur http(s), keine Zugangsdaten in der URL, Ziel muss öffentlich sein (`istGesperrteIp`: privat, Loopback, Link-local/Cloud-Metadaten, CGNAT, Multicast, reserviert, IPv4 in IPv6 verpackt). Hostnamen prüft ein eigener `lookup` beim Verbinden; verbunden wird genau die geprüfte Adresse (kein DNS-Rebinding). 3xx = Fehler. `{ erlaubePrivat: true }` nur für Tests oder bewusst interne Ziele.

## Theme (`src/theme.ts`, Handoff k12)
- `tenant.json` `theme`: `{ standardLook?, tokens?, dunkel?, schriften? }`. `standardLook: "dunkel"` setzt die dunklen Werte auf `:root`, unabhängig vom System (`prefers-color-scheme` zählt dann nicht); nur `<html data-look="hell">` schaltet um. Standard `hell` (folgt dem System). Namen ohne `--`, nur die aus `webLab/design/tokens.css` (Farben `bg text text-soft accent glow on-accent`, dazu Schrift, Größen, Abstände `s1–s7`, `gutter`, `max`, `line`). Unbekannter Name, `; { } < > \ @`, `url()` → Kernel startet nicht. `dunkel` nur Farben.
- Ohne `dunkel` behält der Dunkel-Look die Farben, die der Mandant hell gesetzt hat; der Rest kommt aus dem Standard-Dunkel.
- `schriften: [{ familie, datei: "/fonts/x.woff2", gewicht?, stil? }]` → `@font-face` mit `font-display: swap`, nur selbst gehostet.
- `GET /api/kernel/theme.css` (öffentlich, `Cache-Control: public, max-age=300`, ETag/304), `kernel.theme.css`. Ohne Flackern: per `<link>` im `<head>`, hell/dunkel über `prefers-color-scheme`, `<html data-look>` überschreibt, kein Skript nötig.
- Host: `new Antwort(status, Buffer, { "Content-Type": … })` sendet rohe Bytes.
- Kontrast beim Start (WCAG AA 4,5:1, beide Looks, nur Hex): `text`, `text-soft`, `accent`, `glow` auf `bg`, `on-accent` auf `accent`. Zu schwach → `log("warn", "Kontrast zu schwach")` je Paar, Start läuft weiter. `kontrastWarnungen(theme)` für Tests, `KONTRAST_PAARE` (Text/Fläche) für Module, die Farben prüfen.
- `ctx.theme` `{ hell, dunkel }`: die wirksamen Werte (Standard + Mandant), nur lesend. Für Module, die Farben prüfen (z. B. studio, Kontrast gegen die Basis). Ändern kann es nur der Kernel.
- Alte S4-`tenant.json` (`theme.default`, `--color-*`) passt nicht: bei der Umstellung (u03) umschreiben.

## Texte (`src/texte.ts`, Handoff k12)
- Manifest `texte: { de: { danke: "Danke, {name}!" }, en: {…} }`, global `<modul>.<schluessel>`. `tenant.json`: `sprachen` (erste = Grundsprache, Standard `["de"]`) und `texte: { de: { "kontakt.danke": "…" } }` zum Überschreiben.
- Start bricht ab, wenn ein Schlüssel in einer Sprache aus `sprachen` fehlt (weder Modul noch Mandant), Platzhalter nicht zusammenpassen, der Mandant einen unbekannten Schlüssel oder eine nicht aktive Sprache überschreibt. Keine stille Rückfall-Sprache.
- `ctx.text(schluessel, werte?, sprache?)` (eigene Schlüssel ohne Präfix), `{name}` ohne Wert wirft. `woerterbuch(texte.de)` gibt ein typisiertes `t()` für Modul-Code.
- `GET /api/kernel/texte/:sprache` (öffentlich, ETag/304, 404 für nicht aktive Sprache).

## Mail (`src/mail.ts`, `db/kernel/003.sql`, Handoff k10)
- Manifest `mails: { <vorlage>: { daten: zod, erstelle(daten, ctx) → { betreff, text, html? } } }`. Senden: `ctx.mail.senden(c, vorlage, an, daten, { schluessel })` mit dem Client aus `ctx.db.tx`; prüft Vorlage, Adresse und Daten, dann `kernel.mail_einreihen()` (SECURITY DEFINER, Modul = `session_user`). Rollback = keine Mail.
- Doppelversand-Sperre: `UNIQUE (modul, schluessel)`, zweites Einreihen liefert `false`. Ohne `schluessel` wird jede Mail einzeln verschickt.
- Versand als `mylib_kernel`: `LISTEN kernel_mail` + alle 5 s, eine Mail pro tx (`FOR UPDATE SKIP LOCKED`), gerendert erst beim Versand. Fehler → neuer Versuch nach 10·2^n s, nach 5 Versuchen `tot`; Vorlage/Modul fehlt → sofort `tot`. Mindestens einmal: Absturz zwischen SMTP und Commit kann doppelt senden.
- Gesendete und tote Zeilen (mit Adresse) werden nach 30 Tagen gelöscht, die Sperre gilt also 30 Tage.
- Transport: `KERNEL_SMTP_HOST` (+ `_PORT` 587, `_USER`, `_PASS`, `KERNEL_MAIL_VON`) → SMTP über nodemailer, TLS Pflicht außer lokal (Mailpit: `localhost:1025`). Ohne Host oder unter `node --test` (`NODE_TEST_CONTEXT`) → `Trockenlauf` (sendet nie). `ladeKernel({ mailTransport })` für Tests.
- Läuft nur mit `db` und ohne `queue: false` (nicht in der Smoke-CLI).
- Header (k10, für newsletter): `erstelle` darf `header` liefern, aber nur `List-Unsubscribe` und `List-Unsubscribe-Post` (`MAIL_HEADER`). `pruefeHeader` beim Versand: fremder Name, leer, über 2000 Zeichen, CR/LF oder Steuerzeichen → `MailFehler` → Mail sofort `tot`. Absender, Empfänger, Bcc setzt nur der Kernel.
- Anhänge (für rechnungen): `erstelle` darf `anhaenge: [{ name, typ, inhalt: Buffer }]` liefern; erzeugt erst beim Versand, nicht in der Outbox gespeichert (Vorlage muss aus `daten` wieder dasselbe bauen). `pruefeAnhaenge` beim Versand: höchstens 10 Stück und 10 MiB zusammen (`MAIL_ANHANG_MAX`), Typ nur aus `MAIL_ANHANG_TYPEN` (pdf, txt, csv, ics, png, jpeg; kein HTML/SVG/ausführbar), Name nur Buchstaben/Ziffern/Leerzeichen/`._-()` mit Endung, kein Pfad, nicht leer → sonst `MailFehler` → sofort `tot`.
- Layout (`src/mail-layout.ts`, k10/2): in `erstelle` `...ctx.mail.layout({ titel, vorschau, grund, oberzeile?, inhalt: [ctx.mail.bausteine.absatz(…), .klein, .knopf(https-URL, label), .fakten([[k, v]])] })` → `{ html, text }`. Bausteine nehmen nur Text und escapen; Knopf nur `https://` (Dev: `http://localhost`). Farben aus den hellen Theme-Tokens (Nicht-Hex → Standard), Kopf/Fuß aus `tenant.json marke` (`name`, `rechtlicherName?`, `adresse?`, `email?`; ohne: slug). Sprache = Grundsprache, Texte über `ctx.text`.

## Echtzeit (`src/echtzeit.ts`, Handoff k08)
- `GET /api/kernel/echtzeit` (SSE, Klasse `echtzeit`, Schott 2000): nur angemeldet (401 sonst). `kernel.echtzeit.an({ nutzer: id } | { recht: "x.y" }, "<modul>.<event>", daten)` schickt an alle passenden offenen Verbindungen.
- Module: `ctx.echtzeit.an(ziel, "<modul>.<event>", daten)`, fremdes Präfix wirft. Nur für gerade verbundene Nutzer (plus Puffer); was ankommen muss, zusätzlich speichern oder per Mail.
- Reconnect: Browser schickt `Last-Event-ID`, verpasste passende Events aus dem Puffer (letzte 1000, im Speicher) kommen nach. Nach Neustart ist der Puffer leer.
- Format: `id: <n>` + `data: {"event":"<modul>.<name>","daten":…}` ohne `event:`-Zeile, der Browser verteilt selbst (`packages/web` `verbindeEchtzeit`).
- Admin-Alarm (ersetzt S3 `ShopAlertsGateway`): `ctx.echtzeit.an({ recht: "<modul>.admin" }, "<modul>.alarm", { text, art?: "fehler" })` → Toast in der Admin-Shell, bleibt bis geschlossen.
- Herzschlag alle 25 s (`: ping`), dabei Sitzung neu geprüft: abgemeldet/gesperrt/anderer Nutzer → Verbindung zu, Rechte werden aktualisiert.
- Host: Handler kann `new Strom((res, signal) => …)` liefern; `signal` feuert bei `host.stoppen()`, SSE-Verbindungen gehen dann sofort zu.
- Ein Prozess pro Mandant, kein Redis. Caddy puffert `text/event-stream` nicht (zusätzlich `X-Accel-Buffering: no`).

## Grenzen (bewusst)
- Migrationen laufen als `mylib_migrator` mit CREATEROLE: eine Migration könnte Rollen anlegen. Sie werden reviewt wie Code.
- Eine Migration darf kein `COMMIT`/`BEGIN` enthalten (sie liefe aus ihrer tx heraus), geprüft wird das nicht.
- `ALTER ROLE … PASSWORD` steht im Server-Log, wenn `log_statement` auf `ddl` oder `all` steht. In Produktion auf `none` lassen.
- `app.user_id` sagt, für wen ein Modul handelt, beweist es aber nicht: jede Modul-Rolle kann `set_config` aufrufen. Autorisierung bleibt Sache der Module.
- `.sql` mit LF einchecken (`.gitattributes`), sonst ändert sich die Checksumme.

## Tests
`npm test -w packages/kernel` (Node 26). Die DB-Tests brauchen `KERNEL_TEST_PG` (Superuser-URL, z. B. `postgres://postgres:pw@localhost:5432/postgres`), sonst werden sie übersprungen. Die Dateien laufen nacheinander (`--test-concurrency=1`), weil Rollen für die ganze Instanz gelten. Sie legen die DBs `kernel_migrator_test`, `kernel_konto*_test` und die Rollen `mylib_*`, `konto`, `shop`, `blog`, `evil`, `hoerer` an und räumen sie wieder ab: nicht gegen eine Instanz laufen lassen, die diese Namen nutzt.

- U-s1: `index.ts` exportiert `rechtsseiteHtml`, `RECHTSSEITE_CSS`, `RechtsseitenDaten`, `NeuerRechtstext` (der Static Export rendert Impressum/Datenschutz damit ohne DB). `bin/kernel-start.mjs --host` / `KERNEL_HOST` (Standard 127.0.0.1; im Container 0.0.0.0, damit Caddy den Kernel erreicht).
