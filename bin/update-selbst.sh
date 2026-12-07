#!/usr/bin/env bash
# Selbst gehosteter Kunde: mit Lizenz-Key beim Update-Server fragen, welches Image dran ist, dann wie bei allen
# anderen über update-welle.sh einspielen (Signatur prüfen, Smoke, Rollback). Täglich per Timer/cron.
# Handoff: docs/kernel/betrieb/updates.md, Schritt 4. Anleitung: docs/betrieb.md „Selbst gehostete Kunden“.
#
# Aufruf:  bin/update-selbst.sh
# Env:     UPDATE_SERVER   z. B. https://updates.example.com (ohne /v1/update)
#          LIZENZ_KEY_FILE Datei mit dem Key (Rechte 600), nicht als Argument (Prozessliste)
#          COSIGN_PUB      öffentlicher Schlüssel des Anbieters, MYLIB_CLIENTS wie update-welle.sh
# Exit:    0 aktuell oder umgestellt, 5 Lizenz unbekannt/abgelaufen, 6 Server nicht erreichbar/Antwort kaputt,
#          sonst der Exit von update-welle.sh (1 zurückgerollt, 4 Signatur ungültig).
# Braucht: bash, curl, python3 (JSON lesen), plus was update-welle.sh braucht.
# Herkunft: eigener Code.
set -euo pipefail
hier="$(cd "$(dirname "$0")" && pwd)"
: "${UPDATE_SERVER:?UPDATE_SERVER fehlt}"
: "${LIZENZ_KEY_FILE:?LIZENZ_KEY_FILE fehlt}"
key="$(tr -d ' \r\n' < "$LIZENZ_KEY_FILE")"

antwort="$(mktemp)"; trap 'rm -f "$antwort"' EXIT
# Key über eine Header-Datei von stdin, nicht als Argument
code="$(printf 'Authorization: Bearer %s\n' "$key" | curl -sS -m 20 -o "$antwort" -w '%{http_code}' -H @- \
  "${UPDATE_SERVER%/}/v1/update")" || { echo "Update-Server nicht erreichbar" >&2; exit 6; }
case "$code" in
  200) ;;
  401|403) echo "Lizenz: $(cat "$antwort")" >&2; exit 5 ;;
  *) echo "Update-Server antwortet $code" >&2; exit 6 ;;
esac
read -r kunde kanal image < <(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print(d["kunde"], d["kanal"], d["image"])' "$antwort") || { echo "Antwort kaputt" >&2; exit 6; }

echo "Lizenz $kunde, Kanal $kanal: $image"
exec "$hier/update-welle.sh" "$image" "$kanal" "$kunde"
