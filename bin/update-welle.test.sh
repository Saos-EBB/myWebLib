#!/usr/bin/env bash
# Selbsttest für update-welle.sh mit echtem cosign und einer Wegwerf-Registry (registry:2 in Docker).
# Compose ist eine Attrappe (UPDATE_UP_CMD protokolliert das Image), Smoke-URLs liefert ein lokaler HTTP-Server:
# Datei da = grün, Datei fehlt = rot. Alarme gehen an eine ntfy-Attrappe (curl im PATH).
# Starten: bash bin/update-welle.test.sh   (braucht Docker, cosign ≥ 3, python3)
set -euo pipefail
HIER="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; REG="update-reg-$$"
trap 'docker rm -f "$REG" >/dev/null 2>&1 || true; kill "$WEB" 2>/dev/null || true; rm -rf "$T"' EXIT
fail() { echo "FEHLER: $*"; cat "$T/log" 2>/dev/null; exit 1; }
mkdir -p "$T/bin" "$T/www" "$T/clients"

# Registry mit zwei Images, eines signiert
docker run -d --rm --name "$REG" -p 127.0.0.1::5000 registry:2 >/dev/null
P=$(docker port "$REG" 5000/tcp | head -n 1 | sed 's/.*://')
for i in $(seq 30); do curl -fsS -o /dev/null "http://127.0.0.1:$P/v2/" 2>/dev/null && break; sleep 1; done
digest() { curl -fsSI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json' \
  "http://127.0.0.1:$P/v2/app/manifests/$1" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p'; }
docker tag registry:2 "127.0.0.1:$P/app:alt"; docker push -q "127.0.0.1:$P/app:alt" >/dev/null
docker tag "${UPDATE_TEST_IMAGE2:-postgres:16.16-alpine3.24}" "127.0.0.1:$P/app:neu"; docker push -q "127.0.0.1:$P/app:neu" >/dev/null
ALT="127.0.0.1:$P/app@$(digest alt)"; NEU="127.0.0.1:$P/app@$(digest neu)"
[[ "$NEU" =~ @sha256:[0-9a-f]{64}$ && "$ALT" != "$NEU" ]] || fail "Digests: $ALT $NEU"
(cd "$T" && COSIGN_PASSWORD=pw cosign generate-key-pair >/dev/null 2>&1)
COSIGN_PASSWORD=pw cosign sign --yes --key "$T/cosign.key" --use-signing-config=false --tlog-upload=false "$NEU" >/dev/null 2>&1 \
  || fail "signieren"

# Smoke-Server
(cd "$T/www" && exec python3 -m http.server 0 --bind 127.0.0.1 > "$T/web.log" 2>&1) & WEB=$!
for i in $(seq 30); do WP=$(grep -o 'port [0-9]*' "$T/web.log" | head -n 1 | cut -d' ' -f2) && [ -n "$WP" ] && break; sleep 0.2; done
mandant() { # slug welle kanal
  mkdir -p "$T/clients/$1"
  printf 'APP_IMAGE=%s\nSMOKE_URL=http://127.0.0.1:%s/%s\nUPDATE_WELLE=%s\nUPDATE_KANAL=%s\n' "$ALT" "$WP" "$1" "$2" "$3" > "$T/clients/$1/.env"
  chmod 600 "$T/clients/$1/.env"
}
gruen() { touch "$T/www/$1"; }

cat > "$T/bin/curl" <<X
#!/bin/sh
for a in "\$@"; do case "\$a" in */alarme) echo "alarm \$*" >> "$T/log"; exit 0;; esac; done
exec /usr/bin/curl "\$@"
X
chmod +x "$T/bin/curl"
export PATH="$T/bin:$PATH" MYLIB_CLIENTS="$T/clients" COSIGN_PUB="$T/cosign.pub" NTFY_URL="https://ntfy.test" NTFY_TOKEN=tk_x \
  SMOKE_VERSUCHE=2 SMOKE_PAUSE=0 UPDATE_UP_CMD='echo "up $(basename "$PWD") $(grep ^APP_IMAGE= .env | cut -d= -f2-)" >> '"$T/log"
S="$HIER/update-welle.sh"
img() { grep '^APP_IMAGE=' "$T/clients/$1/.env" | cut -d= -f2-; }

mandant demo 1 voll; mandant anna 2 voll; mandant anton 2 security; mandant berta 2 voll
gruen demo; gruen anna; gruen anton

# 1. Tag statt Digest, falscher Kanal → Exit 2
set +e; bash "$S" "127.0.0.1:$P/app:neu" voll >/dev/null 2>&1; e1=$?; bash "$S" "$NEU" alles >/dev/null 2>&1; e2=$?; set -e
[ $e1 -eq 2 ] && [ $e2 -eq 2 ] || fail "Tag/Kanal nicht abgelehnt ($e1 $e2)"

# 2. Unsigniertes Image → Exit 4, Alarm, nichts angefasst
set +e; bash "$S" "$ALT" voll >/dev/null 2>&1; e=$?; set -e
[ $e -eq 4 ] || fail "unsigniert: Exit $e"
grep -q "X-Title: alle: Signatur ungueltig" "$T/log" || fail "kein Alarm bei unsigniert"
! grep -q "^up " "$T/log" || fail "unsigniert trotzdem gestartet"
[ "$(stat -c %a "$T/clients/demo/.env")" = 600 ] || fail "Rechte .env"

# 3. voll-Welle: demo (Welle 1) zuerst, anton (security) übersprungen, berta rot → zurück, Alarm, Exit 1
: > "$T/log"
set +e; out=$(bash "$S" "$NEU" voll 2>&1); e=$?; set -e
[ $e -eq 1 ] || fail "rot: Exit $e, $out"
[ "$(grep '^up ' "$T/log" | cut -d' ' -f2 | paste -sd' ')" = "demo anna berta berta" ] || fail "Reihenfolge: $(grep '^up ' "$T/log")"
[ "$(img demo)" = "$NEU" ] && [ "$(img anna)" = "$NEU" ] || fail "grüne nicht umgestellt"
[ "$(img berta)" = "$ALT" ] || fail "berta nicht zurückgerollt"
[ "$(img anton)" = "$ALT" ] || fail "security-Mandant bekam voll-Update"
grep -q "anton: nur security, übersprungen" <<< "$out" || fail "anton nicht gemeldet"
grep -q "X-Title: berta: Update zurueckgerollt" "$T/log" || fail "kein Rollback-Alarm"
grep -q "Update zurueckgerollt bei berta um" "$T/log" || fail "Alarm-Text"
[ "$(grep -c '^up ' "$T/log")" -eq 4 ] || fail "Welle nicht gestoppt"

# 4. security-Update an anton, berta jetzt grün; schon aktuelle werden übersprungen
: > "$T/log"; gruen berta
out=$(bash "$S" "$NEU" security) || fail "security: $out"
[ "$(img anton)" = "$NEU" ] && [ "$(img berta)" = "$NEU" ] || fail "security nicht verteilt"
grep -q "demo: schon aktuell" <<< "$out" || fail "aktuell nicht erkannt"
[ "$(grep -c '^up ' "$T/log")" -eq 2 ] || fail "zu viele Starts: $(cat "$T/log")"

# 5. Lock: zweiter Lauf gleichzeitig → Exit 3
exec 8>"${TMPDIR:-/tmp}/mylib-update.lock"; flock -n 8
set +e; bash "$S" "$NEU" voll demo >/dev/null 2>&1; e=$?; set -e
exec 8>&-
[ $e -eq 3 ] || fail "Lock: Exit $e"

echo ok
