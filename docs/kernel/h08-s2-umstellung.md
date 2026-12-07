# H08 S2 auf den Kernel

**Ziel:** `skeletons/s2-product/api` startet nur noch den Kernel mit `prefix: "api"` und den Modulen aus `client.json` (`auth`, `legal`, `payment`, `checkout` plus `modules` des Kunden).

**Wartet auf:** H06, H07 (und damit H01–H05). **Thread:** S2.

## Schritte
1. `api/src/main.ts` ruft `bootstrap()`, alte Controller/Services/Migrationen entfernen.
2. Datenübernahme: Skript `bin/migrate-s2.mjs` kopiert bestehende Tabellen in die Modul-Schemas (einmalig, mit Zählprobe vorher/nachher).
3. Compose (`compose.yml`, `compose.prod.yml`): DB-Init mit Rollen aus H01, Secrets `KERNEL_DB_*`.
4. `mylib check|up|smoke` für S2 grün, `skeletons/s2-product/smoke.mjs` unverändert grün für halde, kern, zirbn, pizzeria, verdealbero.
5. CI-Job S2-Smoke grün, `skeletons/s2-product/AGENTS.md` angepasst, `data/system-plan.md` (H02) je Kunde geprüft.
