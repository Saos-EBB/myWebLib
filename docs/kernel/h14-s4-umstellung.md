# H14 S4 auf den Kernel

**Ziel:** `skeletons/s4-community/backend` startet den Kernel mit `prefix: "api/v1"` und den Modulen aus `clients/<slug>/tenant.json` (Map `modules` wird zur Liste).

**Wartet auf:** H12, H13. **Thread:** S4-Umstellung.

## Schritte
1. admin (`core/admin`, 1646) aufteilen: jede Admin-Funktion in ihr Fachmodul, Rest als Modul `admin` mit `uses` auf alle.
2. DSGVO (`core/gdpr`, 546) auf Kernel-Hooks: jedes Modul liefert Export/Löschen.
3. `setup` (160) in auth (Setup-Token, H04).
4. Tiers core/connect/premium (`tenant.types.ts`) auf Modullisten abbilden, `mylib check` prüft sie.
5. Datenübernahme-Skript, Smoke und CI-Jobs S4 grün für kiez und campus-match.
