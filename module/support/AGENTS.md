# @mylib/modul-support

Support-Tickets zwischen Nutzer und Betreiber. Handoff: `docs/kernel/module/support.md`.

Stand: Schritt 1 (Tickets, Nachrichten, Routen, Audit), Schritt 2 (Mail bei Antwort, Event). Offen: Seiten und Admin-UI.

- Tabellen `support.tickets` (user_id ohne FK, NULL = Gast; `email` als Antwortadresse, weil das Modul die Konto-Adresse nicht kennt) und `support.nachrichten` (erste Nachricht + Antworten, `vom_team`). Handoff nennt die zweite Tabelle `antworten`.
- `POST /api/support` öffentlich (auch gesperrte/abgemeldete Personen), mit Altcha (`altcha: true`, braucht `KERNEL_ALTCHA_SCHLUESSEL`), Grenze `ticketsProStunde` je IP über `rate` (zählt jeden Versuch). Gäste bekommen keine Ticket-ID zurück.
- `GET /api/support` (eigene; `?alle=1` nur mit `support.bearbeiten`, Filter `status`), `GET /api/support/:id`, `POST /api/support/:id/antwort`, `POST /api/support/:id/schliessen`: eigenes Ticket oder Recht, sonst 404. Team-Antwort → `beantwortet`, eigene → `offen`, geschlossen nimmt nichts an (400). Audit `geantwortet`/`geschlossen` nur fürs Team.
- Aufbewahrung: geschlossene Tickets 365 Tage (Job `alte-tickets-loeschen` 03:29). `konto.geloescht`/`loeschen` löschen Tickets mit der Konto-ID; Gast-Tickets hängen an keiner ID.
- Team-Antwort: Mail-Vorlage `antwort` an `tickets.email` (auch Gäste, Text der Antwort steht drin, weil Gäste das Ticket nicht lesen können), Schlüssel `antwort:<nachricht-id>`; Event `support.antwort { ticketId, userId }` nur bei Tickets mit Konto. Beides in der tx der Antwort.
