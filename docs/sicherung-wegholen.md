# Sicherungen vom Server wegholen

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

## Wiederherstellen aus der Kopie

Dateien sind dieselben wie am Server. Einspielen wie in der jeweiligen Anleitung (S2: `skeletons/s2-product/AGENTS.md`, S3: `skeletons/s3-shop/docs/deploy.md`, S4: `skeletons/s4-community/AGENTS.md` → „Wiederherstellen“).
