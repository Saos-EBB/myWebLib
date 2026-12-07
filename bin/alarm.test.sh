#!/bin/sh
# Selbsttest für bin/alarm.sh und packages/betrieb (melde) gegen einen echten ntfy-Server in Docker,
# eingerichtet wie in docs/betrieb.md: deny-all, Absender nur mit Schreibrecht, Leser mit Leserecht.
# Starten: sh bin/alarm.test.sh   (braucht laufendes Docker und node mit gebautem packages/betrieb)
set -eu
hier=$(cd "$(dirname "$0")" && pwd)
image=${NTFY_IMAGE:-binwiederhier/ntfy:v2.38.3}
name="alarm-ntfy-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
fail() { echo "FEHLER: $*"; exit 1; }

docker run -d --rm --name "$name" -p 127.0.0.1::80 -e NTFY_BASE_URL=http://localhost \
  -e NTFY_AUTH_FILE=/tmp/auth.db -e NTFY_AUTH_DEFAULT_ACCESS=deny-all "$image" serve >/dev/null
port=$(docker port "$name" 80/tcp | head -n 1 | sed 's/.*://')
url="http://127.0.0.1:$port"
i=0; until curl -fsS -o /dev/null "$url/v1/health" 2>/dev/null; do i=$((i+1)); [ $i -le 30 ] || fail "ntfy startet nicht"; sleep 1; done
docker exec -e NTFY_PASSWORD=leserpw "$name" ntfy user add leser >/dev/null 2>&1
docker exec -e NTFY_PASSWORD=melderpw "$name" ntfy user add melder >/dev/null 2>&1
docker exec "$name" ntfy access leser alarme read-only >/dev/null 2>&1
docker exec "$name" ntfy access melder alarme write-only >/dev/null 2>&1
token=$(docker exec "$name" ntfy token add melder 2>&1 | grep -o 'tk_[a-z0-9]*' | head -n 1)
[ -n "$token" ] || fail "kein Token"

# 1. Shell-Alarm kommt an, mit genau Mandant, Art, Zeit
NTFY_URL="$url" NTFY_TOKEN="$token" sh "$hier/alarm.sh" update-zurueckgerollt halde || fail "alarm.sh nicht zugestellt"
# 2. Kernel-Weg (melde aus packages/betrieb)
NTFY_URL="$url" NTFY_TOKEN="$token" node -e '
const a = require(process.argv[1]);
a.melde(a.zielAusEnv(), "missbrauch-verdacht", "kiez").then((ok) => process.exit(ok ? 0 : 1));
' "$hier/../packages/betrieb/dist/alarm.js" || fail "melde nicht zugestellt"

msgs=$(curl -fsS -u leser:leserpw "$url/alarme/json?poll=1")
[ -z "${ZEIGEN:-}" ] || echo "$msgs"
echo "$msgs" | grep -q '"title":"halde: Update zurueckgerollt"' || fail "Titel Shell fehlt: $msgs"
echo "$msgs" | grep -Eq '"message":"Update zurueckgerollt bei halde um [0-9T:-]+Z\. Details im Log des Mandanten\."' || fail "Text Shell: $msgs"
echo "$msgs" | grep -q '"title":"kiez: Missbrauchsverdacht"' || fail "Titel melde fehlt: $msgs"
echo "$msgs" | grep -Eq '"message":"Missbrauchsverdacht bei kiez um [0-9T:.-]+Z\. Details im Log des Mandanten\."' || fail "Text melde: $msgs"
[ "$(echo "$msgs" | grep -c '"event":"message"')" -eq 2 ] || fail "nicht genau 2 Meldungen: $msgs"

# 3. Ohne Token, Absender lesen, freier Text, falsche Art → abgelehnt
if NTFY_URL="$url" sh "$hier/alarm.sh" smoke-rot halde 2>/dev/null; then fail "ohne Token zugestellt (deny-all fehlt?)"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$url/alarme/json?poll=1")
[ "$code" = 403 ] || fail "Absender darf lesen ($code)"
set +e
NTFY_URL="$url" NTFY_TOKEN="$token" sh "$hier/alarm.sh" smoke-rot "Max <max@x.at>" 2>/dev/null; e1=$?
NTFY_URL="$url" NTFY_TOKEN="$token" sh "$hier/alarm.sh" inhalt halde 2>/dev/null; e2=$?
NTFY_URL= sh "$hier/alarm.sh" smoke-rot halde 2>/dev/null; e3=$?
set -e
[ $e1 -eq 2 ] && [ $e2 -eq 2 ] || fail "freier Text/Art nicht abgelehnt ($e1 $e2)"
[ $e3 -eq 0 ] || fail "ohne NTFY_URL nicht still ($e3)"

echo ok
