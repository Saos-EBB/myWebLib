#!/usr/bin/env bash
# Image in die Registry schieben, per Digest signieren und gleich prüfen. Gibt die Zeile für update-welle.sh aus.
# Handoff: docs/kernel/betrieb/updates.md, Schritt 2. Anleitung: docs/betrieb.md „Updates in Wellen“.
#
# Aufruf:  bin/image-signieren.sh <registry/name:tag>        (Image ist lokal gebaut: docker build -t … .)
# Env:     COSIGN_KEY  privater Schlüssel: Datei (Standard ./cosign.key) oder env://VAR (CI-Secret)
#          COSIGN_PASSWORD  Passwort des Schlüssels (cosign liest es selbst)
#          COSIGN_PUB  öffentlicher Schlüssel zum Gegenprüfen (Standard ./cosign.pub)
#          COSIGN_REKOR=1  ins öffentliche Rekor-Log schreiben (Standard: nein, Digests bleiben privat)
# Ausgabe: letzte Zeile = <registry/name>@sha256:…  (genau das bekommt update-welle.sh)
# Braucht: bash, docker, cosign ≥ 3.
# Herkunft: eigener Code; cosign (sigstore/cosign, Apache-2.0) wird nur aufgerufen.
set -euo pipefail

[ $# -eq 1 ] || { echo "Aufruf: image-signieren.sh <registry/name:tag>" >&2; exit 2; }
ref="$1"
[[ "$ref" =~ ^[a-z0-9.:/_-]+:[A-Za-z0-9._-]+$ && "$ref" != *@* ]] || { echo "Erwartet name:tag, kein Digest: $ref" >&2; exit 2; }
name="${ref%:*}"
key="${COSIGN_KEY:-cosign.key}"
pub="${COSIGN_PUB:-cosign.pub}"

# Push liefert den Digest, den die Registry für diesen Tag ausliefert (bei Multi-Arch der Index)
out="$(docker push "$ref")"
digest="$(printf '%s\n' "$out" | sed -n 's/.*digest: \(sha256:[0-9a-f]\{64\}\).*/\1/p' | tail -n 1)"
[ -n "$digest" ] || { echo "Kein Digest in der Ausgabe von docker push:" >&2; printf '%s\n' "$out" >&2; exit 1; }
image="$name@$digest"

if [ "${COSIGN_REKOR:-}" = 1 ]; then
  cosign sign --yes --key "$key" "$image"
  cosign verify --key "$pub" "$image" >/dev/null
else
  cosign sign --yes --key "$key" --use-signing-config=false --tlog-upload=false "$image"
  cosign verify --key "$pub" --insecure-ignore-tlog=true "$image" >/dev/null
fi
echo "signiert und geprüft:" >&2
echo "$image"
