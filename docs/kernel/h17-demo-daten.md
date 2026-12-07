# H17 Modul devseed (Demo-Daten)

**Ziel:** Demo- und Testdaten für alle Stufen als eigenes Modul, nur in Entwicklung aktiv. Heute verstreut: S4 `skeletons/s4-community/backend/src/database/seeds/` (demo-seed, demo-users.yaml, demo-relations), Dev-Logins `dev-logins/*.txt`, S3 `modules/dev-auth/`.

**Wartet auf:** H04 und die Module, die es befüllt (je Stufe nach H08, H10, H14). **Thread:** jeweils der Umstellungs-Thread der Stufe.

## Vertrag
- `name: "devseed"`, `requires: ["auth"]`, `uses` = alle Module mit Seed-Port.
- Startfehler, wenn `NODE_ENV=production`.
- Jedes Modul bietet einen Seed-Port in `packages/ports` an (Vorbild yb-java `ports/.../devseed/`), devseed ruft nur diese.
- Passwort aus Env (wie `dev-logins/README.md`), nie im Repo.

## PRs
1. Gerüst + S2/S3 (Betreiber-Login, Beispielbestellungen). 2. S4 (Nutzer, Profile, Beziehungen aus den YAML-Dateien).
