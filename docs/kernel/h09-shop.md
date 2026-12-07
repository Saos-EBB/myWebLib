# H09 Modul shop (S3)

**Ziel:** Commerce aus S3 als Kernel-Modul. Logik wandert, wird nicht neu erfunden.

**Wartet auf:** H04, H05. **Thread:** S3.

## Quelle
`skeletons/s3-shop/backend/src/modules/core/shop/` (3928 Zeilen), `core/system-settings/` (93, wird Kernel-Settings), `shop-alerts/` (59, WebSocket), Migrationen `000_base.sql`–`016_discount_codes.sql`, Queue „shop-invoice“ (BullMQ, wird Kernel-Job).

## Vertrag
- `name: "shop"`, `requires: ["auth", "payment"]`, `uses: ["legal"]`.
- Hört auf `PaymentSucceeded|Failed|Refunded` mit `module = "shop"` statt `shop-payment-events.service.ts`.
- Routen und JSON exakt wie heute unter `/api/v1` (Next-Frontend bleibt).

## PRs (Stack, je ~400 Zeilen)
1. Schema aus 000/007/009/011 (Produkte, Varianten, Bilder), Katalog-Routen (`shop.service.ts`, `shop-variants`, `shop-images`).
2. Checkout und Bestellungen (`shop-checkout`, `shop-orders`, `shop-intake`, `shop-discounts`, 016).
3. Fulfillment, Lieferschein, Follow-up (`shop-fulfillment`, `shop-packing-slip*`, `shop-follow-up`, 010).
4. Rechnungen als Kernel-Job statt BullMQ (`shop-invoice*`), Storno, Erstattung (`shop-refund`).
5. Anfragen, Angebote, Preisrechner, Fälle (`shop-requests`, `shop-cases`, 012–014).
6. Admin (`shop-admin*`, `shop-orders-admin`, CSV), Alerts über Kernel-WebSocket.

Bestehende Jest-Specs aus S3 je PR mitziehen und grün halten.
