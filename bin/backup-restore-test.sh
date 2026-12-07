#!/bin/sh
# Probe-Wiederherstellung: spielt die neueste Datenbank-Sicherung eines Ordners in eine Wegwerf-Datenbank
# und zählt Tabellen und Zeilen. Erst damit ist belegt, dass sich eine Sicherung wirklich einspielen lässt
# (backup.sh prüft jede Nacht nur, ob sie lesbar ist).
#
# Aufruf:  BACKUP_PASSPHRASE=… bin/backup-restore-test.sh <ordner> [image]
#          z. B. bin/backup-restore-test.sh ~/sicherungen/halde
#          S4 (PostGIS): bin/backup-restore-test.sh ~/sicherungen/kiez postgis/postgis:16-3.4
#          <ordner>: wo db-*.dump(.gpg) liegen (Kopie von backup-pull.sh oder BACKUP_DIR am Server)
#          [image]:  dasselbe Postgres-Image wie die db des Kunden (Standard postgres:16.16-alpine3.24, S2/S3)
# Env:     BACKUP_PASSPHRASE oder BACKUP_PASSPHRASE_FILE (Datei mit der Passphrase), nur für .gpg nötig
#          RESTORE_PUSH_URL  optional: Push-URL eines Uptime-Kuma-Push-Monitors (Intervall gut einen Monat)
#          SMOKE_CMD         optional: Befehl, der nach dem Einspielen gegen die Wegwerf-Datenbank läuft, z. B. die App
#                            mit DATABASE_URL=$PROBE_DATABASE_URL starten und ihren Smoke-Test fahren. Exit ≠ 0 = Fehler.
#                            Bekommt PROBE_DATABASE_URL (postgres://postgres:…@127.0.0.1:<port>/probe) in der Umgebung.
# Braucht: sh, docker, gpg (für .gpg), curl nur mit RESTORE_PUSH_URL.
#
# Die Wegwerf-Datenbank liegt im RAM des Containers (--tmpfs), nichts davon bleibt auf der Platte.
# Der Container wird am Ende immer entfernt, auch bei Fehlern.
set -eu

[ $# -ge 1 ] || { echo "Aufruf: backup-restore-test.sh <ordner> [image]" >&2; exit 2; }
dir=$1
image=${2:-postgres:16.16-alpine3.24}
name="restore-probe-$$"

push() {
  [ -n "${RESTORE_PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${RESTORE_PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}
cleanup() {
  status=$?
  docker rm -f "$name" > /dev/null 2>&1 || true
  [ "$status" -eq 0 ] || push down "Probe-Wiederherstellung fehlgeschlagen"
}
trap cleanup EXIT

dump=$(ls -t "$dir"/db-*.dump "$dir"/db-*.dump.gpg 2>/dev/null | head -n 1) || true
[ -n "$dump" ] || { echo "FEHLER: keine db-*.dump(.gpg) in $dir" >&2; exit 1; }
echo "Sicherung: $(basename "$dump")"
case "$dump" in *.gpg)
  [ -n "${BACKUP_PASSPHRASE:-}${BACKUP_PASSPHRASE_FILE:-}" ] ||
    { echo "FEHLER: $(basename "$dump") ist verschlüsselt, BACKUP_PASSPHRASE oder BACKUP_PASSPHRASE_FILE fehlt" >&2; exit 1; } ;;
esac

# Dump nach stdout, .gpg mit der Passphrase über fd 3 (nicht als Argument, sonst steht sie in der Prozessliste)
read_dump() {
  case "$dump" in
    *.gpg)
      if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
        gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$dump" 3< "$BACKUP_PASSPHRASE_FILE"
      elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
        gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$dump" 3<<PASS
$BACKUP_PASSPHRASE
PASS
      fi ;;
    *) cat "$dump" ;;
  esac
}

# Port nur mit SMOKE_CMD nach außen, und dann nur auf 127.0.0.1 (zufälliger freier Port)
publish=""
[ -z "${SMOKE_CMD:-}" ] || publish="-p 127.0.0.1::5432"
# shellcheck disable=SC2086
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=probe -e POSTGRES_DB=probe $publish \
  --tmpfs /var/lib/postgresql/data "$image" > /dev/null

# Über TCP warten: beim ersten Start läuft kurz ein Hilfsserver nur auf dem Socket, danach der echte.
i=0
until docker exec "$name" pg_isready -q -h 127.0.0.1 -U postgres; do
  i=$((i + 1)); [ "$i" -le 60 ] || { echo "FEHLER: Datenbank im Container startet nicht" >&2; exit 1; }
  sleep 1
done

# --no-owner/--no-privileges: die Rollen des Kunden gibt es hier nicht, Inhalt und Struktur zählen.
# Ohne pipefail (fehlt in dash vor Debian-Version 0.5.12-7): scheitert gpg, bekommt pg_restore eine leere oder
# abgeschnittene Eingabe und bricht selbst mit Fehler ab.
read_dump | docker exec -i "$name" pg_restore -U postgres -d probe --no-owner --no-privileges --exit-on-error

counts=$(docker exec -i "$name" psql -U postgres -d probe -At -F ' ' <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', table_schema || '.' || table_name, table_schema, table_name)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1
\gexec
SQL
)
tables=$(printf '%s\n' "$counts" | grep -c . || true)
rows=$(printf '%s\n' "$counts" | awk '{ s += $2 } END { print s + 0 }')
printf '%s\n' "$counts" | sort -k2 -n -r | head -n 5 | sed 's/^/  /'
[ "$tables" -gt 0 ] && [ "$rows" -gt 0 ] || { echo "FEHLER: eingespielt, aber leer ($tables Tabellen, $rows Zeilen)" >&2; exit 1; }

smoke=""
if [ -n "${SMOKE_CMD:-}" ]; then
  port=$(docker port "$name" 5432/tcp | head -n 1 | sed 's/.*://')
  PROBE_DATABASE_URL="postgres://postgres:probe@127.0.0.1:$port/probe" sh -c "$SMOKE_CMD" ||
    { echo "FEHLER: Smoke gegen die eingespielte Datenbank rot" >&2; exit 1; }
  smoke=", Smoke grün"
fi

echo "Probe ok: $(basename "$dump") → $tables Tabellen, $rows Zeilen$smoke"
push up "$(basename "$dump"): $tables Tabellen, $rows Zeilen$smoke"
