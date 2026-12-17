#!/bin/bash
# Smoke gegen jede echte Kernel-tenant.json in clients/* (Handoff k14 Schritt 3, umbau-konzept „CI-Matrix“).
# Kernel-Format = tenant.json mit Schlüssel "module" (alte S4-Dateien haben "modules" und werden übersprungen).
# Mit KERNEL_MIGRATOR_URL/KERNEL_MODUL_URL/KERNEL_URL/KERNEL_DB_MODULE_SECRET gegen die DB, mit KERNEL_TEST_PG (Superuser-URL einer Test-Instanz
# mit pgvector und PostGIS, packages/betrieb/kernel/postgres.Containerfile) je Kunde gegen eine frische DB (bin/smoke-matrix-db.mjs), sonst --ohne-db.
# SMOKE_OHNE_DB=1 erzwingt --ohne-db auch bei gesetztem KERNEL_TEST_PG.
# Exit 0 alle grün (oder keine Kernel-tenant.json), sonst 1.
set -u
cd "$(dirname "$0")/.."
npm run build:packages > /dev/null || { echo "Build kaputt"; exit 1; }
for d in module/*/; do npm run build -w "$d" > /dev/null || { echo "Build kaputt: $d"; exit 1; }; done
# support, kontakt und newsletter verlangen einen Altcha-Schlüssel; für den Smoke reicht ein fester Wert (kein Geheimnis, nie im Betrieb).
export KERNEL_ALTCHA_SCHLUESSEL="${KERNEL_ALTCHA_SCHLUESSEL:-smoke-matrix-nur-fuer-den-smoke-test-0000}"
ohne=--ohne-db; [ -n "${KERNEL_MIGRATOR_URL:-}" ] && ohne=
mitTestDb=; [ -z "${SMOKE_OHNE_DB:-}" ] && [ -z "${KERNEL_MIGRATOR_URL:-}" ] && [ -n "${KERNEL_TEST_PG:-}" ] && mitTestDb=1
# Geheimnisse und Umgebung, die Module beim Start verlangen (nur für diese Prüfung, nie echte Werte): bestellung braucht den Link-Schlüssel,
# öffentliche Formulare (kontakt, newsletter) den Altcha-Schlüssel, zahlung "fake" (Testkasse) NODE_ENV development oder test.
export NODE_ENV="${NODE_ENV:-test}"
export BESTELLUNG_LINK_SCHLUESSEL="${BESTELLUNG_LINK_SCHLUESSEL:-smoke-matrix-link-schluessel-nur-fuer-die-pruefung}"
n=0; rot=0
for f in clients/*/tenant.json; do
  node -e 'process.exit("module" in JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1)' "$f" || continue
  n=$((n+1)); echo "== $f"
  if [ -n "$mitTestDb" ]; then
    node bin/smoke-matrix-db.mjs "$f" || rot=$((rot+1))
  else
    node packages/kernel/dist/smoke-cli.js --tenant "$f" --module bin/kernel-module.mjs $ohne || rot=$((rot+1))
  fi
done
echo "Smoke-Matrix: $n Kernel-tenant.json, $rot rot"
[ "$rot" -eq 0 ]
