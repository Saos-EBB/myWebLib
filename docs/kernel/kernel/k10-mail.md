# K10: Mail-Versand

Beleg: Nachr. 41 (#11: Transport, Layout, Trockenlauf, Doppelversand-Sperre) · wartet auf: `k04`

Ein Versandweg für alle Module: `ctx.mail.senden(vorlage, an, daten)`.

## Inhalt

- Transport-Seam: SMTP (nodemailer), Trockenlauf in Dev/Tests (Mailpit lokal, myWebLib #43).
- Outbox-Tabelle + Queue, Doppelversand-Sperre.
- Layout aus Theme-Tokens, Vorlagen kommen aus den Modulen.
- Quelle: `packages/mail`, `skeletons/s2-product/api/src/mail.service.ts`.

## Sensible Mails

`mails.<vorlage>.sensibel: true` (A3): Die Daten enthalten Geheimnisse (z. B. Einmal-Links). Der Kernel setzt `kernel.mail_outbox.daten` nach dem Versand (`gesendet`) und beim Aufgeben (`tot`) auf `{}`. Solange die Mail auf `wartet` steht, bleiben die Daten für den nächsten Versuch.

## PR-Schritte

1. Outbox + Transport + Trockenlauf
2. Layout + Vorlagen aus Modulen
3. packages/mail hier aufgehen lassen: Layout und TLS-Regel sind im Kernel (Schritte 1–2), das Paket bleibt nur für das alte S2-Skelett und wird mit u04 gelöscht

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Tests senden nie echt
- gleiche Mail zweimal angestoßen → einmal gesendet

## Snippets aus Reusable

- [`mail-transport-seam-mit-trockenlauf`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/mail-transport-seam-mit-trockenlauf)
- [`doppelversand-sperre`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/doppelversand-sperre)
- [`mail-outbox-skip-locked`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/mail-outbox-skip-locked)
