#!/bin/sh
# Läuft einmal beim ersten Start der DB (docker-entrypoint-initdb.d): init.sql braucht psql-Variablen für die Passwörter.
set -eu
psql -v ON_ERROR_STOP=1 -v migrator_pw="$KERNEL_MIGRATOR_PW" -v kernel_pw="$KERNEL_PW" -U postgres -d "$POSTGRES_DB" -f /kernel/init.sql
