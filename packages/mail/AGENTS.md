# @mylib/mail

**Abgelöst durch den Kernel (Handoff k10).** Neue Module nutzen `ctx.mail` aus `@mylib/kernel` (Outbox, Doppelversand-Sperre, Trockenlauf, Layout aus Theme-Tokens), nicht dieses Paket. Layout und TLS-Regel sind dorthin übernommen (`packages/kernel/src/mail-layout.ts`, `src/mail.ts`).

Das einzige Skelett, das es brauchte (`skeletons/s2-product/api`), ist mit U-loeschen gelöscht; das Paket ist ein Kandidat zum Löschen (Saos fragen, `docs/plan/status/U-loeschen.md`) und bleibt bis dahin in `build:packages`. Keine neuen Funktionen hier.

## Inhalt (alt)
`layout(brand, …)` + `blocks(brand)` (p, small, button, facts): Mail-Rahmen aus shop00, nur Tabellen und Inline-Styles, Farben aus dem Kunden-Theme.
`toText(html)` = Textfassung. `SmtpMailer` (SMTP über nodemailer, TLS Pflicht außer lokal/Mailpit; `smtpOptions` = die TLS-Regel) und `ResendMailer` (Resend), beide mit Reply-To Standard = Betreiber, `LogMailer` (nichts senden, loggen, optional HTML-Vorschau).
