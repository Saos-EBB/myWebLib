# Postgres-Image für Kernel-Kunden und für die Test-DB der CI (U-app). Ein Rezept, zwei Ziele, damit Stack und CI nicht auseinanderlaufen.
# Herkunft: Rezept des lokalen Test-Images `localhost/mylib-test-pg:16` (pgvector/pgvector 1.0.0-pg16-trixie + apt postgresql-16-postgis-3).
#   basis    pgvector (Modul wissen). Für alle Kunden ohne `orte`.
#   postgis  zusätzlich PostGIS (Modul orte, Saos 2026-12-16: PostGIS nur dort). Der Stack wählt es nur, wenn `orte` in der tenant.json steht
#            (mylib setzt DB_ZIEL); die CI-Test-DB nimmt es, damit die Tests von orte laufen.
# Lizenzen: pgvector PostgreSQL License, PostGIS GPL-2.0-or-later: nur als Datenbank-Erweiterung im Betrieb und in der Test-DB, nie in einem
# ausgelieferten Bundle und nicht mit dem Code verlinkt (Saos hat PostGIS für module/orte freigegeben).
# Bauen (CI): docker build -f packages/betrieb/kernel/postgres.Containerfile --target postgis -t mylib-test-pg packages/betrieb/kernel
FROM docker.io/pgvector/pgvector:1.0.0-pg16-trixie@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30 AS basis

FROM basis AS postgis
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-16-postgis-3=3.7.0+dfsg-3.pgdg13+1 \
 && rm -rf /var/lib/apt/lists/*
