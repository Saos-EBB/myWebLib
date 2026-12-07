#!/bin/bash
# Smoke gegen jede echte Kernel-tenant.json in clients/* (Handoff k14 Schritt 3, umbau-konzept „CI-Matrix“).
# Kernel-Format = tenant.json mit Schlüssel "module" (alte S4-Dateien haben "modules" und werden übersprungen).
# Mit KERNEL_MIGRATOR_URL/KERNEL_MODUL_URL/KERNEL_URL/KERNEL_DB_MODULE_SECRET gegen die DB, sonst --ohne-db.
# Exit 0 alle grün (oder keine Kernel-tenant.json), sonst 1.
set -u
cd "$(dirname "$0")/.."
npm run build:packages > /dev/null || { echo "Build kaputt"; exit 1; }
for d in module/*/; do npm run build -w "$d" > /dev/null || { echo "Build kaputt: $d"; exit 1; }; done
ohne=--ohne-db; [ -n "${KERNEL_MIGRATOR_URL:-}" ] && ohne=
n=0; rot=0
for f in clients/*/tenant.json; do
  node -e 'process.exit("module" in JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1)' "$f" || continue
  n=$((n+1)); echo "== $f"
  node packages/kernel/dist/smoke-cli.js --tenant "$f" --module bin/kernel-module.mjs $ohne || rot=$((rot+1))
done
echo "Smoke-Matrix: $n Kernel-tenant.json, $rot rot"
[ "$rot" -eq 0 ]
