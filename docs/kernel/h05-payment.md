# H05 Modul payment

**Ziel:** Ein Zahlungsmodul auf Basis von `packages/payment` (Stripe und Testkasse) für S2, S3 und S4.

**Wartet auf:** H01. **Thread:** payment.

## Vertrag
- `name: "payment"`, keine requires.
- Code-Port `Payments` in `packages/ports`: `reserve`, `capture`, `cancel`, `refund`, Webhook-Verarbeitung.
- Event `PaymentSucceeded|PaymentFailed|PaymentRefunded {orderRef, module, amount, currency}` (statt S3 `shop-payment-events.service.ts` → direkter Aufruf).
- Routen: `POST <prefix>/payment/webhook` (Stripe-Signatur), Testkasse `POST <prefix>/payment/fake/*` nur bei `NODE_ENV` development/test (Allowlist wie Reusable `testing/test-doubles/fake-payment-gateway-lokal`).

## Quelle
- `packages/payment/src/` (stripe.ts, fake.ts, types.ts)
- S2 `skeletons/s2-product/api/src/payment.controller.ts` (64)
- S3 `skeletons/s3-shop/backend/src/modules/core/payment/` (303)
- S4 `skeletons/s4-community/backend/src/modules/core/payment/` (589, Coins/Premium – der Coins-Teil gehört zu H13)

## PRs
1. Schema `payments` (Ref, Modul, Betrag, Währung, Status, Idempotenz-Key), Port, Testkasse, Tests mit Fake.
2. Stripe-Webhook mit Signaturprüfung, Events, idempotente Verarbeitung. Test: doppelter Webhook ändert nichts.

## Nicht bauen
Coins, Premium-Codes (H13), Rechnungen (H09).
