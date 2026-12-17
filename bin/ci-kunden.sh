#!/bin/bash
# Exportiert jeden Kernel-Kunden (clients/*/tenant.json mit Schlüssel "module"): Auslieferung statisch, kernel und app,
# mit denselben Befehlen wie die CI (.github/workflows/ci.yml, Job lib) und der Docker-Build (packages/betrieb/kernel/Dockerfile):
#   node bin/kernel-export.mjs --tenant <tenant.json> --aus <ordner>/<slug> --caddy <ordner>/<slug>.caddy
# Danach prüft das Skript je Kunde, dass index.html, 404.html und die Caddy-Pfade da sind. Exit 0 = alle grün, sonst 1 (Liste am Ende).
# Ordner für die Ausgabe: CI_KUNDEN_AUS (Standard: temporär, wird am Ende gelöscht).
set -u
cd "$(dirname "$0")/.."
npm run build:packages > /dev/null || { echo "Build kaputt"; exit 1; }
for d in module/*/; do npm run build -w "$d" > /dev/null || { echo "Build kaputt: $d"; exit 1; }; done
if [ -n "${CI_KUNDEN_AUS:-}" ]; then aus="$CI_KUNDEN_AUS"; mkdir -p "$aus"; else aus=$(mktemp -d); trap 'rm -rf "$aus"' EXIT; fi
n=0; rot=()
for f in clients/*/tenant.json; do
  node -e 'process.exit("module" in JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1)' "$f" || continue
  slug=$(basename "$(dirname "$f")")
  art=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).auslieferung ?? "kernel"' "$f")
  n=$((n+1)); echo "== $slug ($art)"
  if node bin/kernel-export.mjs --tenant "$f" --aus "$aus/$slug" --caddy "$aus/$slug.caddy" \
    && [ -f "$aus/$slug/index.html" ] && [ -f "$aus/$slug/404.html" ] && grep -q '^@app path ' "$aus/$slug.caddy"; then
    echo "ok   $slug"
  else
    echo "ROT  $slug"; rot+=("$slug")
  fi
done
echo "Kunden-Exporte: $n Kunden, ${#rot[@]} rot${rot[*]:+ (${rot[*]})}"
[ "$n" -gt 0 ] && [ "${#rot[@]}" -eq 0 ]
