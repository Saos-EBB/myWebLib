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

## Updates in Wellen

Einmal in der Lib fixen, die CI baut ein Image, du signierst es, `bin/update-welle.sh` verteilt es. Ein Image ohne deine Signatur wird abgelehnt. Ist der Smoke-Test eines Mandanten rot, bekommt er das alte Image zurück, du bekommst einen Alarm und die Welle stoppt.

**Schlüssel (einmal):**
```sh
cosign generate-key-pair        # cosign.key (privat, Passwort) bleibt bei dir bzw. als CI-Secret, cosign.pub auf jeden Server nach /etc/mylib/
```
Signiert wird ohne öffentliches Rekor-Log (`--tlog-upload=false`), damit die Digests deiner Images nicht öffentlich werden. Geprüft wird entsprechend mit `--insecure-ignore-tlog=true`: die Echtheit hängt am Schlüssel, nicht am Log. Wer doch ins Log schreibt, setzt beim Prüfen `COSIGN_REKOR=1`.

**Signieren** (nach dem Build, lokal oder in der CI):
```sh
docker build -t registry.example.com/mylib:2026-12-07 .
COSIGN_KEY=~/.config/cosign/cosign.key COSIGN_PUB=/etc/mylib/cosign.pub bin/image-signieren.sh registry.example.com/mylib:2026-12-07
# letzte Zeile: registry.example.com/mylib@sha256:…  → an update-welle.sh
```
In der CI: `COSIGN_KEY=env://COSIGN_PRIVATE_KEY` und `COSIGN_PASSWORD` als Secrets. Ein CI-Job dafür kommt, sobald es ein Kernel-Image gibt (Dockerfile fehlt noch, Actions läuft zurzeit nicht).

**Pro Mandant** in `clients/<slug>/.env`:

| Key | Bedeutung |
|---|---|
| `APP_IMAGE` | laufendes Image per Digest, Compose nutzt `image: ${APP_IMAGE}` |
| `SMOKE_URL` | muss nach dem Start 2xx liefern |
| `UPDATE_WELLE` | 1 = Demo-Kunden zuerst, Standard 2 |
| `UPDATE_KANAL` | `security` (z. B. die 6 Gratis-Monate) oder `voll` (Standard) |

**Verteilen:**
```sh
bin/update-welle.sh registry.example.com/mylib@sha256:… voll        # alle, Welle 1 zuerst, Kanal-security übersprungen
bin/update-welle.sh registry.example.com/mylib@sha256:… security    # Sicherheits-Fix an alle
bin/update-welle.sh registry.example.com/mylib@sha256:… voll demo1  # nur diese
```
Nur per Digest, nie per Tag. Exit 1 = ein Mandant rot und zurückgerollt, Exit 4 = Signatur ungültig (Alarm „alle: Signatur ungueltig“). Rollback tauscht nur das Image: Migrationen müssen mit dem alten Code weiter funktionieren.

## Selbst gehostete Kunden (Lizenz-Key)

Der Kunde fragt mit seinem Lizenz-Key bei dir, welches Image dran ist, zieht es selbst und spielt es über `update-welle.sh` ein. Die Signatur prüft er mit deinem `cosign.pub`: auch wenn der Update-Server lügt, läuft nur, was du signiert hast.

**Bei dir** (z. B. auf dem Wächter, hinter Caddy `updates.example.com { reverse_proxy 127.0.0.1:8090 }`):
```sh
node packages/betrieb/dist/update-server.js key           # neuer Key für den Kunden + Zeile für lizenzen.json
node packages/betrieb/dist/update-server.js serve /srv/updates 8090
```
- `/srv/updates/lizenzen.json`: `{ "<sha256 des Keys>": { "kunde": "<slug>", "kanal": "security", "bis": "2027-06-07" } }`. Der Key selbst wird nirgends gespeichert. 6 Gratis-Monate = `kanal: security` mit `bis` in 6 Monaten. Nach `bis` gibt es 403 und keine Updates.
- `/srv/updates/releases.json`: `{ "security": "<name>@sha256:…", "voll": "<name>@sha256:…" }`, die Zeilen aus `image-signieren.sh`. Neues Release = Datei ändern, kein Neustart.

**Beim Kunden** (täglich per systemd-Timer oder cron):
```sh
UPDATE_SERVER=https://updates.example.com LIZENZ_KEY_FILE=/etc/mylib/lizenz.key COSIGN_PUB=/etc/mylib/cosign.pub \
  MYLIB_CLIENTS=/srv/myweblib/clients bin/update-selbst.sh
```
Exit 5 = Lizenz unbekannt oder abgelaufen, 6 = Server nicht erreichbar, sonst wie `update-welle.sh`. Der Key geht über stdin an curl, nicht als Argument.
