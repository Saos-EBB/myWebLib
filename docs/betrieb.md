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
