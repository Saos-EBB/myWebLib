# Modul `chat`

Gruppe: Community · Bauwelle 2 · Beleg: Nachr. 39 Punkt 5 (Chat wird normales Modul), umbau-konzept (socket.io nur im Chat-Modul)

Direkt- und Gruppennachrichten. Einziges Modul mit socket.io.

## Abhängigkeiten

- braucht: `profil`
- nutzt, wenn aktiv: `moderation`, `medien`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.echtzeit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'chat',
  version: '0.1.0',
  zweck: 'Direkt- und Gruppennachrichten.',
  braucht: ['profil'],
  nutzt: ['moderation', 'medien'],
  config: z.object({ /* Gruppen an/aus, max. Teilnehmer */ }),
  rechte: ['chat.moderieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['chat.nachricht_gesendet', 'chat.gemeldet'], hoert: ['konto.geloescht', 'moderation.gesperrt'] },
  daten: [
    { tabelle: 'nachrichten', personenbezug: 'inhalt, absender_id', zweck: 'Kommunikation zwischen Nutzern', aufbewahrung: 'bis Löschung durch Person oder Konto' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/chat/unterhaltungen
- GET /api/chat/:id/nachrichten (Keyset)
- WS /api/chat/socket

**Tabellen** (Schema `chat`)
- unterhaltungen
- teilnehmer
- nachrichten

**UI:** Chat-Liste, Unterhaltung

**Config (zod):** Gruppen an/aus, max. Teilnehmer

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| nachrichten | inhalt, absender_id | Kommunikation zwischen Nutzern | bis Löschung durch Person oder Konto |

## Events

Sendet:
- `chat.nachricht_gesendet` → `benachrichtigungen`
- `chat.gemeldet` → `moderation`

Hört:
- `konto.geloescht` ← `kernel`
- `moderation.gesperrt` ← `moderation`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/chat`

Snippets aus Reusable:
- [`chat-scroll-und-optimistisches-senden`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/echtzeit/chat-scroll-und-optimistisches-senden)
- [`keyset-pagination-opaker-cursor`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/keyset-pagination-opaker-cursor)

## PR-Schritte

1. Manifest + Tabellen + REST
2. socket.io ohne Redis-Adapter (ein Prozess pro Mandant)
3. Bans/Benachrichtigungen raus aus dem Gateway (gehen über Kernel-SSE)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nicht-Teilnehmer liest nichts
- Gesperrter Nutzer kann nicht senden

## Gebaut (Abweichungen von diesem Entwurf)

Siehe `module/chat/AGENTS.md`. Kurz: statt socket.io und `WS /api/chat/socket` gilt Senden per `POST` und Empfangen per Kernel-SSE (der Host hat keinen `upgrade`-Haken); zusätzliche Routen (Anlegen, Senden, Löschen, Melden, Moderieren, Verlassen); zusätzliche Tabellen `sperren`, `personen`, `bilder` (Snapshots aus Events); zusätzliche Hörer `moderation.entsperrt`, `profil.geaendert`, `medien.hochgeladen/geloescht`.

## Offen

- Saos: reicht SSE + POST statt socket.io? Tipp-Anzeige und Lesebestätigungen bräuchten einen `upgrade`-Haken im Kernel-Host und socket.io (MIT) im Modul.
- Saos: Sollen Moderatoren Kontext um eine gemeldete Nachricht sehen? Heute nein, nur die gemeldete Nachricht.
- `gruppen.maxTeilnehmer` hat keinen Standard, der Mandant setzt ihn.
