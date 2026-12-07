#!/usr/bin/env bash
# Update in Wellen: Signatur prüfen, Mandant für Mandant umstellen, Smoke-Test, bei Rot zurück, Alarm, Halt.
# Handoff: docs/kernel/betrieb/updates.md, Schritt 3 (Abnahme: unsigniertes Image abgelehnt; roter Smoke →
# altes Image zurück, Welle stoppt). Anleitung: docs/betrieb.md „Updates“.
#
# Aufruf:  bin/update-welle.sh <image@sha256:…> <kanal> [slug …]
#          kanal: security | voll. Ein voll-Update überspringt Mandanten mit UPDATE_KANAL=security.
#          Ohne Slugs: alle Mandanten unter MYLIB_CLIENTS mit APP_IMAGE in der .env, nach UPDATE_WELLE (1 zuerst,
#          Standard 2), dann nach Slug. Der erste rote Smoke stoppt alles danach.
# Pro Mandant in clients/<slug>/.env:
#          APP_IMAGE=<image@sha256:…>   was läuft (wird hier ersetzt, Compose nimmt image: ${APP_IMAGE})
#          SMOKE_URL=https://…           muss nach dem Start 2xx liefern
#          UPDATE_WELLE=1|2|…            optional, Standard 2 (Demo-Kunden auf 1)
#          UPDATE_KANAL=security|voll    optional, Standard voll
# Env:     MYLIB_CLIENTS (Standard /srv/myweblib/clients), COSIGN_PUB (Standard /etc/mylib/cosign.pub),
#          COSIGN_REKOR=1 nur, wenn beim Signieren ins öffentliche Rekor-Log geschrieben wurde (Standard: ohne),
#          UPDATE_UP_CMD (Standard "docker compose up -d --no-deps app", läuft im Ordner des Mandanten),
#          SMOKE_VERSUCHE (10), SMOKE_PAUSE (3 s), NTFY_URL/NTFY_TOKEN für bin/alarm.sh.
# Exit:    0 alle grün, 1 Smoke rot (zurückgerollt), 2 falscher Aufruf/Config, 3 läuft schon, 4 Signatur ungültig.
# Braucht: bash, flock, cosign ≥ 3, curl, docker compose v2.
# Herkunft: Reusable devops/compose-deploy/update-signiert-mit-rollback (eigener Code, Stand
#           main), um Kanäle, Wellen und cosign 3 erweitert. cosign (sigstore/cosign, Apache-2.0)
#           wird nur aufgerufen.
#
# Fallstricke:
#   - Rollback tauscht nur das App-Image. Migrationen sind dann schon gelaufen: jede Migration muss mit dem
#     ALTEN Code noch funktionieren (erst Spalte dazu, Code umstellen, Spalte erst im nächsten Release weg).
#   - Immer per Digest. Ein Tag kann sich zwischen Prüfen und Ziehen ändern.
set -euo pipefail

hier="$(cd "$(dirname "$0")" && pwd)"
BASIS="${MYLIB_CLIENTS:-/srv/myweblib/clients}"
COSIGN_PUB="${COSIGN_PUB:-/etc/mylib/cosign.pub}"
UP_CMD="${UPDATE_UP_CMD:-docker compose up -d --no-deps app}"
SMOKE_VERSUCHE="${SMOKE_VERSUCHE:-10}"
SMOKE_PAUSE="${SMOKE_PAUSE:-3}"

wert() { grep -m1 "^$2=" "$1" | cut -d= -f2- || true; } # $1 .env, $2 Key

setze_image() { # $1 .env, $2 Image; atomar (temp + mv), Rechte bleiben
  local tmp; tmp="$(mktemp "$1.XXXX")"
  chmod --reference="$1" "$tmp" 2>/dev/null || chmod 600 "$tmp"
  grep -v '^APP_IMAGE=' "$1" > "$tmp" || true
  printf 'APP_IMAGE=%s\n' "$2" >> "$tmp"
  mv "$tmp" "$1"
}

smoke() { # $1 URL
  local i
  for ((i = 1; i <= SMOKE_VERSUCHE; i++)); do
    curl -fsS -m 10 -o /dev/null "$1" 2>/dev/null && return 0
    sleep "$SMOKE_PAUSE"
  done
  return 1
}

starte() { (cd "$1" && sh -c "$UP_CMD"); } # Compose liest dort compose.yml und .env

main() {
  [ $# -ge 2 ] || { echo "Aufruf: update-welle.sh <image@sha256:…> <security|voll> [slug …]" >&2; exit 2; }
  local image="$1" kanal="$2"; shift 2
  [[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] || { echo "Nur per Digest (@sha256:…), kein Tag: $image" >&2; exit 2; }
  [[ "$kanal" =~ ^(security|voll)$ ]] || { echo "Kanal muss security oder voll sein: $kanal" >&2; exit 2; }

  local slugs=("$@") s
  if [ ${#slugs[@]} -eq 0 ]; then # alle, nach Welle
    mapfile -t slugs < <(for d in "$BASIS"/*/; do
      s="$(basename "$d")"; [ -f "$d.env" ] && grep -q '^APP_IMAGE=' "$d.env" || continue
      printf '%s %s\n' "$(wert "$d.env" UPDATE_WELLE | grep -E '^[0-9]+$' || echo 2)" "$s"
    done | sort -k1,1n -k2,2 | cut -d' ' -f2)
    [ ${#slugs[@]} -gt 0 ] || { echo "Keine Mandanten mit APP_IMAGE unter $BASIS" >&2; exit 2; }
  fi
  for s in "${slugs[@]}"; do
    [[ "$s" =~ ^[a-z0-9-]+$ ]] || { echo "Slug ungültig: $s" >&2; exit 2; }
    [ -f "$BASIS/$s/.env" ] || { echo "$s: $BASIS/$s/.env fehlt" >&2; exit 2; }
  done

  exec 9>"${TMPDIR:-/tmp}/mylib-update.lock"
  flock -n 9 || { echo "Es läuft schon ein Update" >&2; exit 3; }

  local tlog=(--insecure-ignore-tlog=true) # eigener Schlüssel, kein öffentliches Log (docs/betrieb.md)
  [ "${COSIGN_REKOR:-}" = 1 ] && tlog=()
  if ! cosign verify --key "$COSIGN_PUB" "${tlog[@]}" "$image" >/dev/null 2>&1; then
    echo "Signatur ungültig oder fehlt: $image" >&2
    "$hier/alarm.sh" signatur-ungueltig alle || true
    exit 4
  fi
  echo "Signatur ok: $image"

  local dir alt url mk
  for s in "${slugs[@]}"; do
    dir="$BASIS/$s"
    alt="$(wert "$dir/.env" APP_IMAGE)"; url="$(wert "$dir/.env" SMOKE_URL)"; mk="$(wert "$dir/.env" UPDATE_KANAL)"
    [ -n "$alt" ] || { echo "$s: APP_IMAGE fehlt in .env" >&2; exit 2; }
    [ -n "$url" ] || { echo "$s: SMOKE_URL fehlt in .env" >&2; exit 2; }
    if [ "$kanal" = voll ] && [ "$mk" = security ]; then echo "$s: nur security, übersprungen"; continue; fi
    if [ "$alt" = "$image" ]; then echo "$s: schon aktuell"; continue; fi

    echo "$s: $alt → $image"
    setze_image "$dir/.env" "$image"
    if starte "$dir" && smoke "$url"; then
      echo "$s: grün"
    else
      echo "$s: Smoke rot, zurück auf $alt" >&2
      setze_image "$dir/.env" "$alt"
      starte "$dir" || echo "$s: Neustart mit altem Image fehlgeschlagen" >&2
      "$hier/alarm.sh" update-zurueckgerollt "$s" || true
      exit 1 # Welle stoppt: die übrigen Mandanten bleiben auf dem alten Stand
    fi
  done
}

main "$@"
