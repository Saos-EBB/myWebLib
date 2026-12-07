#!/bin/sh
# Selbsttest für backup-restore-test.sh mit echtem Docker: Dump aus einem Wegwerf-Postgres, unverschlüsselt und
# mit gpg, mit grünem und rotem SMOKE_CMD, leerer Ordner. Kuma-Attrappe über curl im PATH.
# Starten: sh bin/backup-restore-test.test.sh   (braucht laufendes Docker, gpg, psql; sonst übersprungen in npm test)
set -eu
hier=$(cd "$(dirname "$0")" && pwd)
image=${PROBE_IMAGE:-postgres:16.16-alpine3.24}
t=$(mktemp -d); quelle="restore-quelle-$$"
trap 'docker rm -f "$quelle" >/dev/null 2>&1 || true; rm -rf "$t"' EXIT
mkdir -p "$t/bin" "$t/klar" "$t/gpg" "$t/leer"
cat > "$t/bin/curl" <<X
#!/bin/sh
echo "push \$*" >> "$t/log"
X
chmod +x "$t/bin/curl"
export PATH="$t/bin:$PATH" RESTORE_PUSH_URL="https://kuma.test/api/push/abc"
s="$hier/backup-restore-test.sh"
fail() { echo "FEHLER: $*"; cat "$t/log" 2>/dev/null; exit 1; }

# Quelle: zwei Tabellen, drei Zeilen, als Custom-Dump wie backup.sh (pg_dump -Fc)
docker run -d --rm --name "$quelle" -e POSTGRES_PASSWORD=x --tmpfs /var/lib/postgresql/data "$image" >/dev/null
i=0; until docker exec "$quelle" pg_isready -q -h 127.0.0.1 -U postgres; do i=$((i+1)); [ $i -le 60 ] || fail "Quelle startet nicht"; sleep 1; done
docker exec -i "$quelle" psql -q -U postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA shop; CREATE TABLE shop.produkt (id int PRIMARY KEY, name text);
INSERT INTO shop.produkt VALUES (1, 'Filter'), (2, 'Becher');
CREATE TABLE public.kunde (id int); INSERT INTO public.kunde VALUES (1);
SQL
docker exec "$quelle" pg_dump -U postgres -Fc postgres > "$t/klar/db-2026-12-07.dump"
printf 'geheim\n' > "$t/pass"
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$t/pass" --symmetric \
  -o "$t/gpg/db-2026-12-07.dump.gpg" "$t/klar/db-2026-12-07.dump"

# 1. unverschlüsselt → 2 Tabellen, 3 Zeilen, up
out=$(sh "$s" "$t/klar" "$image") || fail "klar: $out"
echo "$out" | grep -q "2 Tabellen, 3 Zeilen" || fail "klar falsch gezählt: $out"
grep -q "status=up" "$t/log" || fail "kein up"

# 2. verschlüsselt, grüner Smoke liest über PROBE_DATABASE_URL die eingespielten Daten (psql auf dem Host)
: > "$t/log"
out=$(BACKUP_PASSPHRASE_FILE="$t/pass" \
  SMOKE_CMD='psql "$PROBE_DATABASE_URL" -At -c "select count(*) from shop.produkt" | grep -qx 2' \
  sh "$s" "$t/gpg" "$image") || fail "gpg+smoke: $out"
echo "$out" | grep -q "Smoke grün" || fail "Smoke nicht gemeldet: $out"
grep -q "status=up" "$t/log" || fail "kein up nach Smoke"

# 3. roter Smoke → Fehler, down, Container weg
: > "$t/log"
if SMOKE_CMD='exit 3' sh "$s" "$t/klar" "$image" >/dev/null 2>&1; then fail "roter Smoke nicht erkannt"; fi
grep -q "status=down" "$t/log" || fail "kein down bei rotem Smoke"
if docker ps -a --format '{{.Names}}' | grep -q '^restore-probe-'; then fail "Probe-Container nicht entfernt"; fi

# 4. falsche Passphrase und leerer Ordner → Fehler
printf 'falsch\n' > "$t/falsch"
if BACKUP_PASSPHRASE_FILE="$t/falsch" sh "$s" "$t/gpg" "$image" >/dev/null 2>&1; then fail "falsche Passphrase nicht erkannt"; fi
if sh "$s" "$t/leer" "$image" >/dev/null 2>&1; then fail "leerer Ordner nicht erkannt"; fi

echo ok
