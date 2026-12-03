# @mylib/mail
`layout(brand, …)` + `blocks(brand)` (p, small, button, facts): Mail-Rahmen aus shop00, nur Tabellen und Inline-Styles, Farben aus dem Kunden-Theme.
`toText(html)` = Textfassung. `SmtpMailer` (SMTP über nodemailer, TLS Pflicht außer lokal/Mailpit; `smtpOptions` = die TLS-Regel) und `ResendMailer` (Resend), beide mit Reply-To Standard = Betreiber, `LogMailer` (nichts senden, loggen, optional HTML-Vorschau).
Welche Mails es gibt, entscheidet das Skelett, nicht dieses Paket.
