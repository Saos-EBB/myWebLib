# @mylib/betrieb

Werkzeuge außerhalb der App (Plan: `docs/kernel/betrieb/`). Unabhängig vom Kernel: laufen auf dem Abholer (PC, Pi), dem Wächter-Server oder in der CI, nie im Mandanten-Prozess.

- Shell-Skripte liegen in `bin/` (wie `backup-pull.sh`), ihre Selbsttests als `bin/*.test.sh`.
- `src/skripte.test.ts` führt diese Selbsttests in `npm test` aus. Fehlt ein Werkzeug (z. B. `restic`), ist der Test übersprungen, nicht grün: Ausgabe lesen.

## Backup
| Schritt | Werkzeug |
|---|---|
| pg_dump pro Mandant, verschlüsselt | `skeletons/*/deploy/backup.sh` (Sidecar im Stack, jede Nacht 3 Uhr) |
| Abholen per rrsync | `bin/backup-pull.sh` |
| Kopie außer Haus | `bin/backup-offsite.sh` (restic) |
| Probe-Wiederherstellung + Smoke | `bin/backup-restore-test.sh` (`SMOKE_CMD` mit `PROBE_DATABASE_URL`) |

Anleitung: `docs/sicherung-wegholen.md`.

## Monitoring
| Schritt | Werkzeug |
|---|---|
| Gatus-Config aus allen Mandanten | `src/gatus.ts` → `dist/gatus.js <clients-ordner>` |
| Wächter-Stack (Gatus + ntfy) | `compose/waechter.yml` |
| Alarm ohne Inhalt | `src/alarm.ts` (`melde`, für den Kernel), `bin/alarm.sh` (für Skripte), gleiche Arten und gleicher Text |

Anleitung: `docs/betrieb.md`.

Offen: Kernel-Anbindung von `melde` an `llm.missbrauch_verdacht`, sobald das Modul `llm` existiert (Events gibt es seit k04).

## Updates
| Schritt | Werkzeug |
|---|---|
| Image pushen, signieren, gegenprüfen | `bin/image-signieren.sh` → Zeile `name@sha256:…` |
| Wellen mit Signaturprüfung, Smoke, Rollback | `bin/update-welle.sh` (cosign ≥ 3, ohne Rekor) |
| Selbst gehostet: Lizenz-Key → Image | Server `src/update-server.ts` (`lizenzen.json` mit sha256 der Keys, `releases.json`), Kunde `bin/update-selbst.sh` → `update-welle.sh` |

Anleitung: `docs/betrieb.md` „Updates“.

Offen: CI gegen alle echten `tenant.json` macht k14 (Smoke-Runner + Matrix), nicht dieses Paket.

## kernel/ (U-s1): Stack für Kernel-Kunden
- `Dockerfile` (Ziele `statisch`, `web-kernel`, `kernel`; Build aus dem Repo-Root, `bin/kernel-export.mjs` läuft im Build), `compose.statisch.yml` (nur Caddy), `compose.yml` (Postgres `pgvector:pg16` mit `init.sql` über `db-init.sh`, Kernel, Caddy), `compose.prod.yml` (80/443, HSTS), `compose.mail-dev.yml` (Mailpit, lokal).
- `Caddyfile` (statisch, `/api/*` → 404 außer `theme.css`), `Caddyfile.kernel` (`/api/*`, `/dsgvo/*` an `kernel:8790`, Impressum/Datenschutz als Datei), `sicher.caddy` (Header, versteckte Dateien, alte `/impressum.html`, Fehlerseite mit Status).
- `smoke.mjs <PUBLIC_URL>`: HTTP-Smoke (Name, Theme-Link, Assets, Header, Rechtsseiten, 404-Seite, `/api/kernel/ui` je Auslieferung). Aufruf macht `mylib smoke`.
- Noch nicht: Sicherung der DB (Sidecar), siehe `docs/plan/status/U-s1.md`.
