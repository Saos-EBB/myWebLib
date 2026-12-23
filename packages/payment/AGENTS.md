# @mylib/payment
`PaymentGateway`: `createCheckout` → Weiterleitungs-URL, `parseWebhook` → neutrales `PaymentEvent` (`paid`, `expired`).
`StripeGateway` (Checkout-Seite, sofortiger Einzug), `FakeGateway` (Testkasse im Speicher, nur lokal). Aus früherer Shop (privat), vereinfacht.
Ein neues Gateway implementiert nur das Interface; das Skelett wählt per `PAYMENTS`.
