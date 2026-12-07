# @mylib/modul-zahlung

Modul `zahlung` (Handoff `docs/kernel/module/zahlung.md`). Stand: Schritt 2 (Manifest, Zahlung starten, Anbieter `fake` und `stripe`, Webhook).

- Config in `tenant.json`: `{ "module": { "zahlung": { "anbieter": "fake", "waehrung": "EUR" } } }`. `fake` nur mit `NODE_ENV=development` oder `test`, sonst (auch ohne NODE_ENV) startet der Kernel nicht.
- Stripe: `{ "anbieter": "stripe", "erfolgUrl": "https://…", "abbruchUrl": "https://…" }`, Umgebung `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (nicht in `secrets` des Manifests, weil `fake` sie nicht braucht; geprüft beim Laden, fehlt eins → Kernel startet nicht). Stripe-Bibliothek `stripe` 23.2.0 (MIT).
- Stripe Checkout (`src/stripe.ts`): eine Position, `metadata.zahlung_id`, Idempotency-Key `zahlung-checkout-<id>`. Aufruf außerhalb der tx; scheitert er, bleibt die Zahlung offen ohne URL und der nächste Start nimmt denselben Schlüssel. Kein Stripe-Kunde, keine E-Mail gespeichert.
- Webhook `POST /api/zahlung/webhook` (öffentlich, nur Stripe): Signatur über die rohen Bytes (`stripe-signature`, 300 s), sonst 400. `webhook_ereignisse` sperrt Doppel in derselben tx wie die Statusänderung. Gebucht nur, wenn Sitzung, Betrag und Währung passen (sonst Log `error`/`warn`, 200). `completed`/`async_payment_succeeded` mit `paid` → bezahlt, `async_payment_failed`/`expired` → fehlgeschlagen. Nur `offen` ändert sich (spätes `expired` nach bezahlt egal).
- `zahlungModul({ env?, stripeApi? })` baut das Modul (Tests: Ersatz-Server statt api.stripe.com); Standard-Export = `zahlungModul()`.
- `starteZahlung(ctx, { betragCent, referenz })` → `{ id, url }`. Gleiche Referenz, solange offen: dieselbe Zahlung; bezahlt: Fehler; nach Fehlschlag: neue. Wird zum Port `zahlung.starten`, sobald Ports entschieden sind (bis dahin nicht von außen erreichbar).
- Testkasse (nur `fake`): `POST /api/zahlung/fake/:id/bezahlen` bzw. `…/ablehnen` (öffentlich, 30/min). Nur `offen` ändert sich, sonst kommt der Status zurück. Events `zahlung.eingegangen { zahlungId, referenz, betragCent, waehrung }`, `zahlung.fehlgeschlagen { zahlungId, referenz }` in derselben tx.
- Tabellen `zahlung.zahlungen` (SELECT/INSERT/UPDATE), `zahlung.webhook_ereignisse` (SELECT/INSERT), kein DELETE.
- `daten: "keine"`: gespeichert werden Referenz, Betrag, Stripe-Sitzung, keine Person. Mit Abos (user_id) kommen `daten`, `export`, `loeschen` (nach k06) und Audit (k07).
- Noch nicht: Abos + Erstattung + Hörer `reklamation.erstattung_angefordert` (Schritt 3), `packages/payment` auflösen (Schritt 4), UI.
- Tests: `npm test -w module/zahlung`, Postgres-Teil mit `KERNEL_TEST_PG` (DB `modul_zahlung_test`, DB `modul_zahlung_stripe_test`, Rollen `konto`, `dsgvo`, `zahlung`, `hoerer`, `mylib_*`).
