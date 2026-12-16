# @mylib/modul-support

Support-Tickets zwischen Nutzer und Betreiber. Handoff: `docs/kernel/module/support.md`.

Stand: Schritt 1 (Tickets, Nachrichten, Routen, Audit), Schritt 2 (Mail bei Antwort, Event), Schritt 3 (Seiten und Admin, unten).

- Tabellen `support.tickets` (user_id ohne FK, NULL = Gast; `email` als Antwortadresse, weil das Modul die Konto-Adresse nicht kennt) und `support.nachrichten` (erste Nachricht + Antworten, `vom_team`). Handoff nennt die zweite Tabelle `antworten`.
- `POST /api/support` öffentlich (auch gesperrte/abgemeldete Personen), mit Altcha (`altcha: true`, braucht `KERNEL_ALTCHA_SCHLUESSEL`), Grenze `ticketsProStunde` je IP über `rate` (zählt jeden Versuch). Gäste bekommen keine Ticket-ID zurück.
- `GET /api/support` (eigene; `?alle=1` nur mit `support.bearbeiten`, Filter `status`), `GET /api/support/:id`, `POST /api/support/:id/antwort`, `POST /api/support/:id/schliessen`: eigenes Ticket oder Recht, sonst 404. Team-Antwort → `beantwortet`, eigene → `offen`, geschlossen nimmt nichts an (400). Audit `geantwortet`/`geschlossen` nur fürs Team.
- Aufbewahrung: geschlossene Tickets 365 Tage (Job `alte-tickets-loeschen` 03:29). `konto.geloescht`/`loeschen` löschen Tickets mit der Konto-ID; Gast-Tickets hängen an keiner ID.
- Team-Antwort: Mail-Vorlage `antwort` an `tickets.email` (auch Gäste, Text der Antwort steht drin, weil Gäste das Ticket nicht lesen können), Schlüssel `antwort:<nachricht-id>`; Event `support.antwort { ticketId, userId }` nur bei Tickets mit Konto. Beides in der tx der Antwort.

## UI (U-s4)
- `ui/seiten.tsx`: `/support` (öffentlich: Formular mit Mail, Kategorie, Betreff, Text; Angemeldete haben die Mail vorbelegt; vor dem Senden löst der Browser die Altcha-Aufgabe, `altchaNutzlast` aus `@mylib/web`, Header `X-Altcha`), `/support/tickets` und `/support/tickets/:id` (angemeldet: eigene Anfragen, Verlauf, Antworten, Schließen). Navigation „Support“.
- `ui/admin.tsx`: `/admin/support` (Recht `support.bearbeiten`): alle Tickets mit Status-Filter, Verlauf, Antwort als Team (Mail geht über das Backend) und Schließen.
- `css/support.css`, nur Tokens; Token-Lint läuft in `npm test`.
- Nicht gebaut: Kategorien-Verwaltung, Anhänge, Suche, interne Notizen, Zuweisung an Bearbeiter.
