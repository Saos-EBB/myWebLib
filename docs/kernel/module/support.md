# Modul `support`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#20)

Support-Tickets zwischen Nutzer und Betreiber.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'support',
  version: '0.1.0',
  zweck: 'Support-Tickets zwischen Nutzer und Betreiber.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Kategorien */ }),
  rechte: ['support.bearbeiten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['support.antwort'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'tickets', personenbezug: 'user_id, email, text', zweck: 'Support', aufbewahrung: 'Vorschlag 12 Monate nach Abschluss' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/support
- GET /api/support (eigene oder support.bearbeiten)
- POST /api/support/:id/antwort

**Tabellen** (Schema `support`)
- tickets
- antworten

**UI:** Ticket-Formular, Liste, Admin

**Config (zod):** Kategorien

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| tickets | user_id, email, text | Support | Vorschlag 12 Monate nach Abschluss |

## Events

Sendet:
- `support.antwort` → `benachrichtigungen`

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/support`

Snippets aus Reusable:
- [`sql-guarded-statusuebergang`](https://github.com/Saos-EBB/Reusable/tree/main/db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang)

## PR-Schritte

1. Manifest + Tabellen + Routen
2. Admin + Mail bei Antwort

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nutzer sieht nur eigene Tickets

## Offen

–
