# Sicherungen vom Server wegholen und Wiederherstellung proben

`backup.sh` (S2, S3, S4) sichert jede Nacht nach `BACKUP_DIR` **auf demselben Server**. Fällt der Server aus oder übernimmt ihn jemand, sind die Sicherungen mit weg. `bin/backup-pull.sh` holt sie deshalb auf einen anderen Rechner: erst den eigenen PC, später einen Raspberry Pi (gleiches Skript).

Prinzip: **der andere Rechner holt ab (Pull)**. Der Server hat keinen Zugang zu ihm und kann die Kopien weder lesen noch löschen. Der Schlüssel des Abholers darf am Server nur einen Ordner lesen, sonst nichts (`rrsync -ro`). Die Dateien bleiben verschlüsselt (`BACKUP_PASSPHRASE`), der Abholer braucht die Passphrase nicht.

## 1. Server

**rsync muss mindestens 3.5.0 sein.** Ältere `rrsync` lassen sich aus dem erlaubten Ordner heraus missbrauchen (CVE-2026-53783). Debian hat das in den Sicherheits-Updates 3.5.0+ds1-0+deb12u1 (bookworm) und 3.5.0+ds1-0+deb13u1 (trixie) behoben.

```sh
apt update && apt install rsync    # bringt /usr/bin/rrsync mit (Debian/Ubuntu)
rsync --version | head -1          # muss 3.5.0 oder neuer sein
```

Die Sicherungen gehören root (`umask 077` im Container), daher kommt der Schlüssel zu root, aber festgenagelt auf einen Befehl. In `/root/.ssh/authorized_keys` eine Zeile je Kunde und Abholer:

```
command="rrsync -ro /srv/myweblib/clients/halde/backups",restrict ssh-ed25519 AAAA… sicherung-halde-pc
```

- Pfad = absoluter `BACKUP_DIR` des Kunden auf dem Server.
- `restrict` schaltet Terminal, Weiterleitungen und Agent ab. `-ro` = nur lesen, kein Löschen.
- Debians Standard `PermitRootLogin prohibit-password` lässt diesen Schlüssel zu. Wer sich sonst nie als root anmeldet, kann `PermitRootLogin forced-commands-only` setzen.

## 2. Abholer (PC, später Pi)

```sh
ssh-keygen -t ed25519 -N "" -f ~/.ssh/sicherung-halde   # öffentlichen Teil in die Zeile oben
```

`~/.ssh/config`:

```
Host sicherung-halde
  HostName halde.at
  User root
  IdentityFile ~/.ssh/sicherung-halde
```

Erster Lauf von Hand (fragt einmal nach dem Host-Schlüssel des Servers):

```sh
bin/backup-pull.sh sicherung-halde ~/sicherungen/halde
```

Danach liegen die Dateien in `~/sicherungen/halde` (nur für dich lesbar), 90 Tage lang (`KEEP_DAYS`). Das Skript bricht mit Fehler ab, wenn die neueste Sicherung älter als 36 Stunden ist (`MAX_AGE_HOURS`), also wenn der Server nicht mehr sichert oder das Abholen nicht klappt.

Optional `PULL_PUSH_URL`: eigener Push-Monitor in Uptime Kuma (zweiter Monitor neben dem vom Server, Intervall etwa 25 h). Meldet „up“ nach jedem erfolgreichen Abholen, „down“ bei jedem Fehler.

### Zeitplan am PC: systemd-Timer

Der PC ist nicht immer an. `Persistent=true` holt einen verpassten Lauf nach dem Einschalten nach (systemd.timer(5)). Der Timer läuft als dein Benutzer, solange du angemeldet bist.

`~/.config/systemd/user/sicherung-halde.service`:

```ini
[Unit]
Description=Sicherungen von halde abholen

[Service]
Type=oneshot
ExecStart=%h/myweblib/bin/backup-pull.sh sicherung-halde %h/sicherungen/halde
# Environment=PULL_PUSH_URL=https://kuma.example.at/api/push/…
```

`~/.config/systemd/user/sicherung-halde.timer`:

```ini
[Unit]
Description=Sicherungen von halde täglich abholen

[Timer]
OnCalendar=*-*-* 06:30
Persistent=true

[Install]
WantedBy=timers.target
```

```sh
systemctl --user daemon-reload && systemctl --user enable --now sicherung-halde.timer
systemctl --user list-timers          # nächster Lauf
journalctl --user -u sicherung-halde  # Ausgabe der Läufe
```

### Später: Raspberry Pi

Gleiches Skript, gleicher Schlüsselweg (eigener Schlüssel für den Pi, eigene Zeile am Server, den PC-Schlüssel danach entfernen). Der Pi läuft durchgehend, daher reicht cron:

```
30 6 * * * /home/pi/myweblib/bin/backup-pull.sh sicherung-halde /mnt/usb/sicherungen/halde
```

Ziel besser auf einen USB-Datenträger statt auf die SD-Karte legen.

## Zweite Kopie außer Haus (restic)

Brennt der Abholer ab, sind die Kopien wieder weg. `bin/backup-offsite.sh` legt den ganzen Abhol-Ordner zusätzlich mit restic ab (externe Platte, S3, B2, SFTP): verschlüsselt, als Schnappschuss, mit Aufbewahrung täglich 14 / wöchentlich 8 / monatlich 12 und einer Lese-Stichprobe (`restic check --read-data-subset 5%`).

```sh
apt install restic                                      # ≥ 0.16
install -m 600 /dev/null ~/.config/restic/pw && pwgen 32 1 > ~/.config/restic/pw   # oder Passwortmanager
RESTIC_REPOSITORY=/mnt/usb/restic RESTIC_PASSWORD_FILE=~/.config/restic/pw restic init   # einmal
RESTIC_REPOSITORY=/mnt/usb/restic RESTIC_PASSWORD_FILE=~/.config/restic/pw bin/backup-offsite.sh ~/sicherungen
```

- Kein automatisches `init`: ist die Platte nicht eingehängt, bricht das Skript ab, statt still ein Repository auf der Systemplatte anzulegen.
- Passwort verloren = Kopie verloren. Getrennt aufbewahren.
- Zugang beim Speicheranbieter ohne Löschrecht (Object Lock / Append-only), sonst löscht ein Angreifer auf dem Abholer auch diese Kopie. `prune` dann von einem anderen Rechner.
- Die Dateien sind schon mit gpg verschlüsselt, restic dedupliziert sie kaum: jede Nacht kostet ihren vollen Platz.
- Optional `PUSH_URL`: eigener Push-Monitor, „up“ nach Erfolg, „down“ bei jedem Abbruch.

Zeitplan: als zweiter Befehl im Abhol-Service (`ExecStart=` zweimal, läuft nacheinander), Repository und Passwort über `Environment=RESTIC_REPOSITORY=…` und `Environment=RESTIC_PASSWORD_FILE=%h/.config/restic/pw`.

## Probe-Wiederherstellung (einmal im Monat)

`backup.sh` prüft jede Nacht nur, ob die Sicherung lesbar ist. Ob sie sich wirklich einspielen lässt, zeigt `bin/backup-restore-test.sh`: neueste `db-*` aus dem Ordner in eine Wegwerf-Datenbank (Docker-Container, Daten nur im RAM), dann Tabellen und Zeilen zählen. Kein Fehler, aber 0 Tabellen oder 0 Zeilen gilt auch als Fehler. Der Container wird immer entfernt.

```sh
BACKUP_PASSPHRASE_FILE=~/.config/sicherung/halde.pass bin/backup-restore-test.sh ~/sicherungen/halde
# S4 braucht das PostGIS-Image wie die db des Kunden:
BACKUP_PASSPHRASE_FILE=~/.config/sicherung/kiez.pass bin/backup-restore-test.sh ~/sicherungen/kiez postgis/postgis:16-3.4
```

- Passphrase am besten als Datei mit Rechten 600 (`BACKUP_PASSPHRASE_FILE`), nicht in die Service-Datei schreiben.
- Ausgabe: die fünf größten Tabellen und „Probe ok: … → N Tabellen, M Zeilen“. Die Zahl lohnt einen Blick: fällt sie plötzlich stark, stimmt etwas nicht.
- Optional `RESTORE_PUSH_URL`: eigener Kuma-Push-Monitor mit Intervall gut einem Monat.
- Braucht Docker und gpg auf dem Rechner, der prüft.

### Mit Smoke-Test

Einspielen allein zeigt nicht, dass die App mit den Daten startet. `SMOKE_CMD` läuft nach dem Einspielen und bekommt `PROBE_DATABASE_URL` (Wegwerf-Datenbank, nur auf `127.0.0.1`). Rot (Exit ≠ 0) zählt als Fehler, „down“ geht raus, der Container wird trotzdem entfernt.

```sh
SMOKE_CMD='psql "$PROBE_DATABASE_URL" -At -c "select count(*) from shop.produkt" | grep -qv "^0$"' \
  BACKUP_PASSPHRASE_FILE=~/.config/sicherung/halde.pass bin/backup-restore-test.sh ~/sicherungen/halde
```

Sobald der Kernel seinen Smoke-Runner hat (`docs/kernel/kernel/k14-smoke-tests.md`), kommt hier der Start der App gegen `PROBE_DATABASE_URL` mit ihren `smoke`-Prüfungen hinein.

systemd-Timer wie oben, nur mit `OnCalendar=monthly` und `ExecStart=%h/myweblib/bin/backup-restore-test.sh %h/sicherungen/halde` plus `Environment=BACKUP_PASSPHRASE_FILE=%h/.config/sicherung/halde.pass`.

## Wiederherstellen aus der Kopie

Dateien sind dieselben wie am Server. Einspielen für Kernel-Kunden: `bin/backup-restore-test.sh` zeigt den Weg (Dump mit `gpg` entschlüsseln, `pg_restore`). Die Anleitungen der alten Skelette stehen nur noch in der Git-Geschichte (`skeletons/*/AGENTS.md`, Commit vor dem Lösch-Commit, `git log --diff-filter=D -- skeletons`).
