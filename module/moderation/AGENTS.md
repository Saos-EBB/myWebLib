# @mylib/modul-moderation

Meldungen, Strikes, Sperren, Wortfilter. Handoff: `docs/kernel/module/moderation.md`.

Stand: Schritt 1 (Meldungen). Offen: Sperren, Strikes, Auto-Sperre-Job, Event `moderation.gesperrt` (Schritt 2), Wortfilter (Schritt 3; als Port nicht entschieden), Admin-Seiten, Anbindung an k06/k07.

- Routen: `GET /api/moderation/gruende` (öffentlich), `POST /api/moderation/meldung` (Sitzung nötig; sich selbst 400, unbekannter Grund 400, doppelt offen = 202 ohne neue Zeile, über `meldungenProTag` 429), `GET /api/moderation/meldungen?status&gemeldet&vor` und `POST /api/moderation/meldungen/:id/abschliessen` (Recht `moderation.bearbeiten`).
- Config: `gruende` (Standard aus S4 ReportReason), `meldungenProTag` (20).
- Aufbewahrung 365 Tage, Job `alte-meldungen-loeschen` (03:23). `konto.geloescht` und `loeschen` entfernen Meldungen von und über die Person.
- Export: eigene Meldungen ganz, Meldungen über die Person ohne Melder und Text.
- `hoert: chat.gemeldet, board.gemeldet, bewertungen.eingegangen` noch nicht: die Event-Schemas legen die Sender-Module fest.
