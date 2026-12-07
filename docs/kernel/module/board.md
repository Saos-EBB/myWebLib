# Modul `board`

Gruppe: Community · Bauwelle 2 · Beleg: Nachr. 41 (#17)

Schwarzes Brett: Beiträge und Antworten.

## Abhängigkeiten

- braucht: `profil`
- nutzt, wenn aktiv: `moderation`, `orte`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'board',
  version: '0.1.0',
  zweck: 'Schwarzes Brett: Beiträge und Antworten.',
  braucht: ['profil'],
  nutzt: ['moderation', 'orte'],
  config: z.object({ /* Kategorien */ }),
  rechte: ['board.moderieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['board.antwort', 'board.gemeldet'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'beitraege', personenbezug: 'user_id, text', zweck: 'Austausch', aufbewahrung: 'bis Löschung' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/board
- POST /api/board
- POST /api/board/:id/antwort

**Tabellen** (Schema `board`)
- beitraege
- antworten

**UI:** Liste, Beitrag

**Config (zod):** Kategorien

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| beitraege | user_id, text | Austausch | bis Löschung |

## Events

Sendet:
- `board.antwort` → `benachrichtigungen`, `suche`
- `board.gemeldet` → `moderation`

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/board`

Snippets aus Reusable:
- [`keyset-pagination-opaker-cursor`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/keyset-pagination-opaker-cursor)

## PR-Schritte

1. Manifest + Tabellen + Routen
2. Meldung über moderation, export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Fremden Beitrag löschen → 403

## Offen

–
