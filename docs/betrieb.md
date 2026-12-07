# Betrieb: Überwachung und Updates

Werkzeuge außerhalb der App (Plan: `docs/kernel/betrieb/`). Sicherungen: [sicherung-wegholen.md](sicherung-wegholen.md).

## Statusseite und Uptime (Gatus)

Ein Monitor pro Kundenseite, erzeugt aus `clients/<slug>/` auf dem App-Server. Neuer Kunde mit Domain = automatisch überwacht.

```sh
# auf dem App-Server (nach npm run build:packages)
node packages/betrieb/dist/gatus.js /srv/myweblib/clients > /tmp/config.yaml
# übersprungene Ordner (ohne Domain in .env) stehen auf stderr
scp /tmp/config.yaml waechter:/srv/waechter/gatus/config.yaml
```

- Domain = `SITE_ADDRESS` aus `clients/<slug>/.env` (wie `mylib deploy`). Titel der Startseite = `client.json → meta.title`, sonst `name`, sonst `tenant.json → brand.name`.
- Geprüft wird: Status 200, Titel im `<title>`, Antwort unter 3 s, Zertifikat noch über 10 Tage gültig. Alle 2 Minuten, Alarm nach 3 Fehlern, Entwarnung nach 2 Erfolgen.
- Wächter-Stack: `packages/betrieb/compose/waechter.yml` auf einem **anderen** Server. `.env` daneben mit `NTFY_TOKEN=tk_…` (Gatus ignoriert ntfy ohne `tk_`-Token).
- Prüft nur, was von außen sichtbar ist. Ob Sicherungen laufen, melden die Push-URLs der Backup-Skripte.

## Alarme aufs Handy (ntfy)

Eigener ntfy-Server im Wächter-Stack (`compose/waechter.yml`), Zugriff standardmäßig gesperrt. Meldungen enthalten **nur Mandant, Art und Zeit**, nie Inhalte (keine Mail-Texte, Namen, Eingaben): sonst verarbeitest du personenbezogene Daten der Kunden.

```sh
cd /srv/waechter
docker compose -f waechter.yml up -d ntfy
docker compose -f waechter.yml exec ntfy ntfy user add --role=admin saos     # fragt nach Passwort, für die Handy-App
docker compose -f waechter.yml exec ntfy ntfy user add melder
docker compose -f waechter.yml exec ntfy ntfy access melder alarme write-only
docker compose -f waechter.yml exec ntfy ntfy token add melder                # tk_… → NTFY_TOKEN
```

Handy-App: Server-URL eintragen, als `saos` anmelden, Topic `alarme` abonnieren.

Wer meldet:
- **Gatus** (Seite down, Titel falsch, Zertifikat läuft ab), über `NTFY_TOKEN` in der `.env` des Wächters.
- **Shell-Skripte** (Update-Wellen): `bin/alarm.sh <art> <mandant>` mit `NTFY_URL`, `NTFY_TOKEN`.
- **Kernel**: `melde(ziel, art, mandant)` aus `packages/betrieb/src/alarm.ts`, für `llm.missbrauch_verdacht` u. a., sobald Events (k04) und das Modul `llm` stehen.

Arten: `update-zurueckgerollt`, `signatur-ungueltig`, `smoke-rot`, `backup-fehlt`, `missbrauch-verdacht`. Mandant nur als Slug, es gibt keinen Parameter für freien Text. Gleiche Art + Mandant höchstens alle 10 Minuten (Kernel-Weg).
