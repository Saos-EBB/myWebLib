# @mylib/modul-benachrichtigungen

Glocke in der App. Handoff: `docs/kernel/module/benachrichtigungen.md`.

Stand: Schritt 1 (Tabelle, Hörer, Routen), Schritt 2 (live per Kernel-SSE). Offen: Glocke/Liste im Frontend.

- Tabelle `benachrichtigungen.benachrichtigungen` (user_id ohne FK, `typ` = Event-Name, `bezug`, `daten` jsonb, `gelesen`). Ungelesene zum selben (user, typ, bezug) werden zusammengeführt (Unique-Index + `ON CONFLICT`): so bleibt der Hörer idempotent.
- Hört auf `support.antwort` (Bezug = Ticket), `chat.nachricht_gesendet` (Bezug = Unterhaltung, Empfänger = `empfaengerId`; viele Nachrichten einer Unterhaltung bleiben eine ungelesene Zeile, das Event hat keinen Text), `matching.treffer` (Bezug = Treffer, Daten `{ trefferId, mitId }`; matching sendet je Person ein Event) und `board.antwort` (`{ beitragId, antwortId, von, an }` → Benachrichtigung für `an`, Bezug = Beitrag, Daten `{ beitragId }`; mehrere ungelesene Antworten zum selben Beitrag sind eine Zeile). Weitere Quellen kommen in `QUELLEN` in `src/index.ts`, sobald ihre Sender und Schemas existieren. Config `events` wählt aus den bekannten; unbekannte Namen → Kernel startet nicht.
- `GET /api/benachrichtigungen?ungelesen=1` (eigene, max. 100, plus Zähler `ungelesen`), `POST /api/benachrichtigungen/gelesen { ids? }` (ohne ids alle eigenen). Sitzung nötig.
- 90 Tage nach letzter Änderung gelöscht (Job `alte-loeschen` 03:41). `konto.geloescht`/`loeschen` entfernen alle der Person.
- Live (k08): nach dem Commit `ctx.echtzeit.an({ nutzer }, "benachrichtigungen.neu", { benachrichtigung, ungelesen })`; nach „gelesen“ `benachrichtigungen.gelesen { ungelesen }` an die eigenen Tabs. Nicht verbunden = kein Verlust, die Zeile liegt in der DB.
