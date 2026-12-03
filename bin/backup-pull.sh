#!/bin/sh
# Holt die Sicherungen eines Kunden vom Server auf diesen Rechner (eigener PC, später ein Raspberry Pi).
# Pull statt Push: der Server hat keinen Zugang zu diesem Rechner. Wer den Server übernimmt, kann die Kopien
# hier weder lesen noch löschen. Die Dateien bleiben so verschlüsselt, wie backup.sh sie geschrieben hat.
#
# Aufruf:  bin/backup-pull.sh <ssh-host> <lokaler-ordner>
#          z. B. bin/backup-pull.sh sicherung-halde ~/sicherungen/halde
#          <ssh-host> ist ein Eintrag in ~/.ssh/config (HostName, User, Port, IdentityFile).
#          Der Schlüssel ist auf dem Server auf "rrsync -ro <BACKUP_DIR>" beschränkt: nur lesen, nur dieser Ordner.
#          Einrichtung (Server, Schlüssel, Zeitplan): docs/sicherung-wegholen.md
# Env:     KEEP_DAYS      lokale Kopien so viele Tage aufheben (Standard 90; mehr als die 14 Tage am Server,
#                         sonst holt rsync gelöschte Dateien wieder)
#          MAX_AGE_HOURS  Fehler, wenn die neueste Sicherung älter ist (Standard 36; Server sichert um 3 Uhr)
#          PULL_PUSH_URL  optional: Push-URL eines eigenen Uptime-Kuma-Push-Monitors für dieses Abholen
# Braucht: sh, rsync, ssh, find; curl nur mit PULL_PUSH_URL.
set -eu

[ $# -eq 2 ] || { echo "Aufruf: backup-pull.sh <ssh-host> <lokaler-ordner>" >&2; exit 2; }
host=$1
dest=$2
keep=${KEEP_DAYS:-90}
max_age=${MAX_AGE_HOURS:-36}
[ "$keep" -gt 14 ] || { echo "KEEP_DAYS muss größer als 14 sein (Server hebt 14 Tage auf)" >&2; exit 2; }

# wie backup.sh: up nach Erfolg, down bei jedem Abbruch, ein Fehler beim Push stoppt nichts
push() {
  [ -n "${PULL_PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${PULL_PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}
trap '[ $? -eq 0 ] || push down "Abholen von $host fehlgeschlagen"' EXIT

umask 077
mkdir -p "$dest"

# -rt: Dateien samt Zeitstempel vom Server (für die Altersprüfung unten), Rechte nach umask 077 statt vom Server.
# --partial-dir: abgebrochene Übertragung landet nicht als halbe Datei neben den fertigen.
# Kein --delete: hier verschwindet nur, was KEEP_DAYS überschreitet.
rsync -rt --partial-dir=.teil -e "ssh -o BatchMode=yes" "$host:" "$dest/"

# nur Dateien aus backup.sh, nie fremde
find "$dest" -maxdepth 1 -type f \( -name 'db-*' -o -name 'fotos-*' -o -name 'medien-*' \) -mtime +"$keep" -delete

# Die neueste Sicherung muss frisch sein, sonst sichert der Server nicht mehr (oder das Abholen hängt).
if ! find "$dest" -maxdepth 1 -type f -name 'db-*' -mmin -"$((max_age * 60))" | grep -q .; then
  echo "FEHLER: keine Sicherung jünger als $max_age h in $dest" >&2; exit 1
fi

newest=$(ls -t "$dest"/db-* | head -n 1)
echo "Abgeholt von $host: neueste $(basename "$newest"), $(find "$dest" -maxdepth 1 -type f | wc -l) Dateien in $dest"
push up "neueste $(basename "$newest")"
