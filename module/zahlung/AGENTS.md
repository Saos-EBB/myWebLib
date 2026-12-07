# @mylib/modul-zahlung

Modul `zahlung` (Handoff `docs/kernel/module/zahlung.md`). Stand: Schritt 1 (Manifest, Zahlung starten, Anbieter `fake`).

- Config in `tenant.json`: `{ "module": { "zahlung": { "anbieter": "fake", "waehrung": "EUR" } } }`. `fake` nur mit `NODE_ENV=development` oder `test`, sonst (auch ohne NODE_ENV) startet der Kernel nicht.
- `starteZahlung(ctx, { betragCent, referenz })` → `{ id, url }`. Gleiche Referenz, solange offen: dieselbe Zahlung; bezahlt: Fehler; nach Fehlschlag: neue. Wird zum Port `zahlung.starten`, sobald Ports entschieden sind (bis dahin nicht von außen erreichbar).
- Testkasse: `POST /api/zahlung/fake/:id/bezahlen` bzw. `…/ablehnen` (öffentlich, 30/min). Nur `offen` ändert sich, sonst kommt der Status zurück. Events `zahlung.eingegangen { zahlungId, referenz, betragCent, waehrung }`, `zahlung.fehlgeschlagen { zahlungId, referenz }` in derselben tx.
- Tabelle `zahlung.zahlungen` (Migration `sql/001.sql`), Rolle darf SELECT/INSERT/UPDATE, kein DELETE.
- `daten: "keine"`: Schritt 1 speichert keine Person. Mit Stripe/Abos kommen `daten`, `export`, `loeschen` (nach k06) und Audit (k07).
- Noch nicht: Stripe + Webhook (Schritt 2), Abos + Erstattung + Hörer `reklamation.erstattung_angefordert` (Schritt 3), `packages/payment` auflösen (Schritt 4), UI.
- Tests: `npm test -w module/zahlung`, Postgres-Teil mit `KERNEL_TEST_PG` (DB `modul_zahlung_test`, Rollen `konto`, `zahlung`, `hoerer`, `mylib_*`).
