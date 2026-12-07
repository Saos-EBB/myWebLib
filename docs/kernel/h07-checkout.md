# H07 Modul checkout (S2)

**Ziel:** Produkte aus `client.json`, Varianten, Gast-Kasse mit Order-Token, Pfand, Bestellverwaltung für den Betreiber.

**Wartet auf:** H04, H05. **Thread:** S2.

## Quelle
- `skeletons/s2-product/api/src/shop.service.ts` (145), `public.controller.ts` (23), `admin.controller.ts` (99, Bestellteil), `dto.ts`
- Migrationen `001_init.sql`, `003_deposit.sql`
- `packages/core` (`variants`, `formatPrice`), Währung je Bestellung (myWebLib PR #41)

## Vertrag
- `name: "checkout"`, `requires: ["auth", "payment"]`, `uses: ["legal"]` (AGB-Fassung an der Bestellung).
- Hört auf `PaymentSucceeded` mit `module = "checkout"`.
- Routen und JSON-Formen exakt wie heute unter `/api` (Frontend `skeletons/s2-product/web` bleibt).

## PRs
1. Schema, Katalog aus client.json, Bestellung anlegen, Order-Token. 2. Bezahlstatus per Event, Bestellmail. 3. Admin-Routen (Liste, Status, Summen in Bestellwährung).
