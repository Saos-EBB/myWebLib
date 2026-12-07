#!/usr/bin/env bash
# Selbsttest für update-selbst.sh: echter Update-Server (packages/betrieb), echte Registry, echtes cosign.
# Starten: bash bin/update-selbst.test.sh   (braucht Docker, cosign ≥ 3, node mit gebautem packages/betrieb, python3)
set -euo pipefail
HIER="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; REG="selbst-reg-$$"; SRV=""
trap 'docker rm -f "$REG" >/dev/null 2>&1 || true; [ -z "$SRV" ] || kill "$SRV" 2>/dev/null || true; rm -rf "$T"' EXIT
fail() { echo "FEHLER: $*"; exit 1; }
mkdir -p "$T/srv" "$T/clients/tischler"

docker run -d --rm --name "$REG" -p 127.0.0.1::5000 registry:2 >/dev/null
P=$(docker port "$REG" 5000/tcp | head -n 1 | sed 's/.*://')
for i in $(seq 30); do curl -fsS -o /dev/null "http://127.0.0.1:$P/v2/" 2>/dev/null && break; sleep 1; done
(cd "$T" && COSIGN_PASSWORD=pw cosign generate-key-pair >/dev/null 2>&1)
docker tag registry:2 "127.0.0.1:$P/mylib:sec"; docker tag "${UPDATE_TEST_IMAGE2:-postgres:16.16-alpine3.24}" "127.0.0.1:$P/mylib:unsigniert"
SEC=$(COSIGN_KEY="$T/cosign.key" COSIGN_PASSWORD=pw COSIGN_PUB="$T/cosign.pub" bash "$HIER/image-signieren.sh" "127.0.0.1:$P/mylib:sec" 2>/dev/null | tail -n 1)
out=$(docker push "127.0.0.1:$P/mylib:unsigniert"); UNS="127.0.0.1:$P/mylib@$(printf '%s\n' "$out" | sed -n 's/.*digest: \(sha256:[0-9a-f]\{64\}\).*/\1/p' | tail -n 1)"

# Server: zwei Lizenzen (gültig security, abgelaufen)
B="$HIER/../packages/betrieb/dist/update-server.js"
KEY=lz_gueltiger-test-key; ALT_KEY=lz_abgelaufener-key
h() { node -e 'console.log(require(process.argv[1]).hashKey(process.argv[2]))' "$B" "$1"; }
printf '{"%s":{"kunde":"tischler","kanal":"security","bis":"2099-01-01"},"%s":{"kunde":"tischler","kanal":"voll","bis":"2020-01-01"}}' \
  "$(h $KEY)" "$(h $ALT_KEY)" > "$T/srv/lizenzen.json"
printf '{"security":"%s","voll":"%s"}' "$SEC" "$UNS" > "$T/srv/releases.json"
SP=$((20000 + $$ % 10000))
node "$B" serve "$T/srv" "$SP" > "$T/srv.log" 2>&1 & SRV=$!
for i in $(seq 50); do grep -q "Update-Server" "$T/srv.log" && break; sleep 0.2; done
grep -q "Update-Server" "$T/srv.log" || fail "Server startet nicht: $(cat "$T/srv.log")"

printf 'APP_IMAGE=alt@sha256:%s\nSMOKE_URL=http://127.0.0.1:%s/v2/\n' "$(printf 'c%.0s' {1..64})" "$P" > "$T/clients/tischler/.env"
printf '%s\n' "$KEY" > "$T/key"; chmod 600 "$T/key"
export UPDATE_SERVER="http://127.0.0.1:$SP" LIZENZ_KEY_FILE="$T/key" MYLIB_CLIENTS="$T/clients" COSIGN_PUB="$T/cosign.pub" \
  UPDATE_UP_CMD=true NTFY_URL= SMOKE_VERSUCHE=1 SMOKE_PAUSE=0
S="$HIER/update-selbst.sh"

# 1. gültige Lizenz → signiertes security-Image eingespielt
out=$(bash "$S" 2>&1) || fail "gültig: $out"
grep -qx "APP_IMAGE=$SEC" "$T/clients/tischler/.env" || fail "nicht umgestellt: $out"
# 2. zweiter Lauf → schon aktuell
bash "$S" 2>&1 | grep -q "tischler: schon aktuell" || fail "zweiter Lauf"
# 3. abgelaufene Lizenz → Exit 5, nichts geändert
printf '%s\n' "$ALT_KEY" > "$T/key"
set +e; bash "$S" >/dev/null 2>&1; e=$?; set -e
[ $e -eq 5 ] || fail "abgelaufen: Exit $e"
# 4. Server liefert unsigniertes Image → Exit 4, altes bleibt
printf '%s\n' "$KEY" > "$T/key"; printf '{"security":"%s"}' "$UNS" > "$T/srv/releases.json"
set +e; bash "$S" >/dev/null 2>&1; e=$?; set -e
[ $e -eq 4 ] || fail "unsigniert: Exit $e"
grep -qx "APP_IMAGE=$SEC" "$T/clients/tischler/.env" || fail "unsigniert trotzdem umgestellt"
# 5. Server weg → Exit 6; Key nie in der Prozessliste (nur über stdin an curl)
kill "$SRV"; wait "$SRV" 2>/dev/null || true; SRV=""
set +e; bash "$S" >/dev/null 2>&1; e=$?; set -e
[ $e -eq 6 ] || fail "Server weg: Exit $e"
grep -q -- '-H @-' "$S" || fail "Key nicht über stdin"

echo ok
