#!/usr/bin/env bash
# Selbsttest für image-signieren.sh: Wegwerf-Registry, Image signieren, Ergebnis mit update-welle.sh verteilen.
# Starten: bash bin/image-signieren.test.sh   (braucht Docker, cosign ≥ 3)
set -euo pipefail
HIER="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; REG="sign-reg-$$"
trap 'docker rm -f "$REG" >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
fail() { echo "FEHLER: $*"; exit 1; }

docker run -d --rm --name "$REG" -p 127.0.0.1::5000 registry:2 >/dev/null
P=$(docker port "$REG" 5000/tcp | head -n 1 | sed 's/.*://')
for i in $(seq 30); do curl -fsS -o /dev/null "http://127.0.0.1:$P/v2/" 2>/dev/null && break; sleep 1; done
(cd "$T" && COSIGN_PASSWORD=pw cosign generate-key-pair >/dev/null 2>&1)
docker tag registry:2 "127.0.0.1:$P/mylib:1"

# 1. Falsche Aufrufe
set +e; bash "$HIER/image-signieren.sh" "127.0.0.1:$P/mylib" >/dev/null 2>&1; e1=$?
bash "$HIER/image-signieren.sh" "127.0.0.1:$P/mylib@sha256:$(printf 'a%.0s' {1..64})" >/dev/null 2>&1; e2=$?; set -e
[ $e1 -eq 2 ] && [ $e2 -eq 2 ] || fail "falscher Aufruf nicht abgelehnt ($e1 $e2)"

# 2. Signieren mit Schlüssel aus env:// (wie in der CI)
export COSIGN_KEY_INHALT; COSIGN_KEY_INHALT="$(cat "$T/cosign.key")"
image=$(COSIGN_KEY=env://COSIGN_KEY_INHALT COSIGN_PASSWORD=pw COSIGN_PUB="$T/cosign.pub" \
  bash "$HIER/image-signieren.sh" "127.0.0.1:$P/mylib:1" 2>/dev/null | tail -n 1)
reg=$(curl -fsSI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json' \
  "http://127.0.0.1:$P/v2/mylib/manifests/1" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p')
[ "$image" = "127.0.0.1:$P/mylib@$reg" ] || fail "Digest $image ≠ Registry $reg"

# 3. update-welle.sh nimmt genau diese Zeile an
mkdir -p "$T/clients/demo"; printf 'APP_IMAGE=alt@sha256:%s\nSMOKE_URL=http://127.0.0.1:%s/v2/\n' "$(printf 'b%.0s' {1..64})" "$P" > "$T/clients/demo/.env"
MYLIB_CLIENTS="$T/clients" COSIGN_PUB="$T/cosign.pub" UPDATE_UP_CMD=true NTFY_URL= \
  bash "$HIER/update-welle.sh" "$image" voll >/dev/null || fail "update-welle lehnt signiertes Image ab"
grep -qx "APP_IMAGE=$image" "$T/clients/demo/.env" || fail "nicht verteilt"

# 4. Falscher Schlüssel beim Gegenprüfen → Fehler
(cd "$T" && COSIGN_PASSWORD=x cosign generate-key-pair --output-key-prefix fremd >/dev/null 2>&1)
docker tag registry:2 "127.0.0.1:$P/mylib:2"
if COSIGN_KEY="$T/cosign.key" COSIGN_PASSWORD=pw COSIGN_PUB="$T/fremd.pub" \
  bash "$HIER/image-signieren.sh" "127.0.0.1:$P/mylib:2" >/dev/null 2>&1; then fail "falscher Prüfschlüssel nicht erkannt"; fi

echo ok
