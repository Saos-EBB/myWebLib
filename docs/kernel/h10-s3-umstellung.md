# H10 S3 auf den Kernel

**Ziel:** `skeletons/s3-shop/backend` startet den Kernel mit `prefix: "api/v1"`, Modulen `legal, auth, payment, shop`.

**Wartet auf:** H09. **Thread:** S3.

## Schritte
1. `main.ts` → `bootstrap()`, Worker-Prozess (`worker.ts`) entfällt oder startet nur Kernel-Jobs.
2. Redis nur noch, wenn ein Modul es braucht (Rate-Limit/Cache prüfen), sonst aus `deploy/compose.yml`.
3. Datenübernahme-Skript wie H08, Probe mit Seed-Daten von maschenwerk.
4. `skeletons/s3-shop/smoke.mjs`, CI-Job S3 (Backend, Integrationstest, Frontend) grün.
5. `skeletons/s3-shop/AGENTS.md`, `docs/build-log.md`.
