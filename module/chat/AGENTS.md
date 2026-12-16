# @mylib/modul-chat

Direkt- und Gruppennachrichten. Handoff: `docs/kernel/module/chat.md`.

Stand: REST, Sperren, Melden/Moderieren, Echtzeit per Kernel-SSE, Bildnachrichten. Seiten: `/chat` (Liste), `/chat/neu?mit=<id>` (Start vom Profil aus, ohne Personensuche), `/chat/:id` (Verlauf, optimistisches Senden, SSE, „Ältere laden“, Löschen, Melden nur wenn moderation Gründe liefert). Zustand rein in `ui/zustand.ts`, CSS `css/chat.css` nur Tokens. Listeneinträge sind einfache Links (Seitenwechsel lädt neu).

- **Kein socket.io.** Der Kernel-Host gibt Modulen keinen `upgrade`-Haken. Senden per `POST`, Empfangen per `ctx.echtzeit.an({ nutzer }, "chat.nachricht", …)` nach dem Commit (Browser: `verbindeEchtzeit`). Offen für Saos: Tipp-Anzeige und Lesebestätigungen bräuchten einen Kernel-Haken und socket.io.
- Braucht `profil` (Snapshot per `profil.geaendert` in `personen`: Name, Bild, Sichtbarkeit). `moderation`/`medien` nur in `nutzt` (Startreihenfolge); chat ruft keine Ports auf. Sperren kommen als Event (`moderation.gesperrt/entsperrt` → Tabelle `sperren`; aktiv, wenn `bis` leer oder in der Zukunft), Bilder als Event (`medien.hochgeladen/geloescht` → `bilder`).
- Config: `gruppen: { maxTeilnehmer ≥ 3 }`, optional. Ohne den Schlüssel nur Direktnachrichten; ist er gesetzt, ist `maxTeilnehmer` Pflicht (kein Standard, den setzt der Mandant).
- Routen (alle mit Sitzung, außer Moderation mit Recht `chat.moderieren`; ungültige ID, fremde und unbekannte Unterhaltung sehen gleich aus = 404):
  - `GET /api/chat/unterhaltungen`, `POST /api/chat/unterhaltungen { mit: uuid[], titel? }` (ein Gegenüber = Direkt, 201 neu / 200 bestehend; mehrere = Gruppe; Gegenüber nur, wenn `personen` es kennt und nicht `privat`; Gesperrte 403)
  - `GET /api/chat/:id/nachrichten?vor=` (Keyset, 50 je Seite, älteste zuerst, `naechster` = opaker Cursor oder null), `POST /api/chat/:id/nachrichten { inhalt?, medienId? }` (Text 1..10 000; gesperrt 403; ohne Gegenüber 409; fremdes Bild 400; höchstens 20 in 10 s je Person, 429)
  - `DELETE /api/chat/nachrichten/:id` (eigene, Inhalt und Bild weg, Zeile bleibt als „gelöscht“), `DELETE /api/chat/:id/teilnahme` (verlassen; der letzte löscht die Unterhaltung)
  - `POST /api/chat/nachrichten/:id/melden { grund, text? }` (202; Event `chat.gemeldet` mit Notiz, ohne Inhalt), Moderation: `GET /api/chat/nachrichten/:id` (nur gemeldete, Audit `gemeldete_gelesen`), `POST …/entfernen { grund }` (Audit `nachricht_entfernt`)
- Events: sendet `chat.nachricht_gesendet` (je Empfänger, ohne Inhalt) und `chat.gemeldet`; hört `konto.geloescht`, `moderation.gesperrt/entsperrt`, `profil.geaendert`, `medien.hochgeladen/geloescht` (alle idempotent). SSE an die Teilnehmer: `chat.nachricht`, `chat.geloescht`.
- DSGVO: `export` nur eigene Nachrichten und Teilnahmen; `loeschen`/`konto.geloescht` löschen Nachrichten ganz.
- Die Grenze „20 in 10 s“ zählt je Person in der DB (nicht je IP wie `rate`), mit Advisory-Lock.
- Nicht gebaut: socket.io, Tipp-Anzeige, Lesebestätigungen, Ungelesen-Zähler (kommt von `benachrichtigungen`), Kontaktanfragen, Blockieren, Betreuungs-Freigabe, Audio, Wortfilter, Aufbewahrungs-Job, Teilnehmer nachträglich hinzufügen, Personensuche.
