#!/bin/sh
# Alarm aufs Handy über ntfy, ohne Inhalt: nur Mandant, Art, Zeit (docs/kernel/betrieb/monitoring.md).
# Gleiche Arten und gleiches Format wie packages/betrieb/src/alarm.ts. Kein Parameter für freien Text.
#
# Aufruf:  bin/alarm.sh <art> <mandant>
#          art: update-zurueckgerollt | signatur-ungueltig | smoke-rot | backup-fehlt | missbrauch-verdacht
#          mandant: Slug (a-z, 0-9, -) oder "alle"
# Env:     NTFY_URL (ohne: nichts melden, Exit 0), NTFY_TOPIC (Standard alarme), NTFY_TOKEN (tk_…)
# Exit:    0 zugestellt oder NTFY_URL leer, 1 nicht zugestellt, 2 falscher Aufruf. Nie mehr als 5 s.
# Herkunft: Reusable devops/betrieb-monitoring/alarm-aufs-handy-ntfy (eigener Code).
set -eu
[ $# -eq 2 ] || { echo "Aufruf: alarm.sh <art> <mandant>" >&2; exit 2; }
art=$1; mandant=$2
case "$art" in
  update-zurueckgerollt) titel="Update zurueckgerollt"; prio=4 ;;
  signatur-ungueltig)    titel="Signatur ungueltig"; prio=5 ;;
  smoke-rot)             titel="Smoke-Test rot"; prio=4 ;;
  backup-fehlt)          titel="Backup fehlt"; prio=4 ;;
  missbrauch-verdacht)   titel="Missbrauchsverdacht"; prio=5 ;;
  *) echo "Art unbekannt: $art" >&2; exit 2 ;;
esac
printf '%s' "$mandant" | grep -Eqx '[a-z0-9-]{1,40}' || { echo "Mandant muss ein Slug sein" >&2; exit 2; }
[ -n "${NTFY_URL:-}" ] || { echo "NTFY_URL fehlt, kein Alarm" >&2; exit 0; }
tags=warning; [ "$art" = missbrauch-verdacht ] && tags=rotating_light
zeit=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -fsS -m 5 -o /dev/null -H "Authorization: Bearer ${NTFY_TOKEN:-}" -H "X-Title: $mandant: $titel" \
  -H "X-Priority: $prio" -H "X-Tags: $tags" \
  --data-binary "$titel bei $mandant um $zeit. Details im Log des Mandanten." \
  "${NTFY_URL%/}/${NTFY_TOPIC:-alarme}" || { echo "Alarm nicht zugestellt" >&2; exit 1; }
