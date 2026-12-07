# H18 Modul safeguard (optional)

**Ziel:** Schutz-Moderation aus YourBrand übernehmen. Gibt es **nicht** in myWebLib: S4 ist eine Kopie von YourBrand `18c19df` und kennt das Modul nicht (`skeletons/s4-community/backend/src/common/tenant/tenant.types.ts:6`), YourBrand hat es heute (`YourBrand/backend/src/modules/core/safeguard/`, 19 Dateien, 3452 Zeilen; `tenant.types.ts:15`).

**Wartet auf:** H11, H12. **Thread:** S4-Extras, nur wenn Saos es will.

## Vorgehen
1. YourBrand-Stand von safeguard lesen, Spec mit Routen, Tabellen, Ports schreiben und Saos zeigen.
2. Danach PRs wie bei den anderen S4-Modulen.
