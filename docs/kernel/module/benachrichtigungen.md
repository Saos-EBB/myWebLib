# Modul `benachrichtigungen`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#15)

Glocke in der App: sammelt Events anderer Module, liefert per Kernel-SSE aus.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.echtzeit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'benachrichtigungen',
  version: '0.1.0',
  zweck: 'Glocke in der App: sammelt Events anderer Module, liefert per Kernel-SSE aus.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* welche Events eine Benachrichtigung auslösen */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: [], hoert: ['chat.nachricht_gesendet', 'matching.treffer', 'support.antwort', 'board.antwort'] },
  daten: [
    { tabelle: 'benachrichtigungen', personenbezug: 'user_id, text', zweck: 'Hinweise an Nutzer', aufbewahrung: 'Vorschlag 90 Tage' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // alte löschen (täglich)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/benachrichtigungen
- POST /api/benachrichtigungen/gelesen

**Tabellen** (Schema `benachrichtigungen`)
- benachrichtigungen

**UI:** Glocke + Liste

**Config (zod):** welche Events eine Benachrichtigung auslösen

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| benachrichtigungen | user_id, text | Hinweise an Nutzer | Vorschlag 90 Tage |

## Events

Sendet:
–

Hört:
- `chat.nachricht_gesendet` ← `chat`
- `matching.treffer` ← `matching`
- `support.antwort` ← `support`
- `board.antwort` ← `board`

## Jobs und Secrets

- Jobs: alte löschen (täglich)
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/notifications`

Snippets aus Reusable:
- [`benachrichtigungen-zusammenfuehren`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/state/benachrichtigungen-zusammenfuehren)
- [`aufraeumen-ohne-scheduler`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/aufraeumen-ohne-scheduler)

## PR-Schritte

1. Manifest + Tabelle + Event-Abos aus config
2. Auslieferung über ctx.echtzeit (k08)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Event eines inaktiven Moduls stört nicht
- Zustellung per SSE an den richtigen Nutzer

## Offen

–
