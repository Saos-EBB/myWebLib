# Modul `guthaben`

Gruppe: Verkaufen · Bauwelle 1 · Beleg: Nachr. 41 (#11): „Coins sind echtes Geld und kommen nach guthaben“

Coins/Guthaben als Ledger (echtes Geld).

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: `zahlung`
- wird gebraucht von: `spiele`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'guthaben',
  version: '0.1.0',
  zweck: 'Coins/Guthaben als Ledger (echtes Geld).',
  braucht: [],
  nutzt: ['zahlung'],
  config: z.object({ /* Name der Währung, Kurs */ }),
  rechte: ['guthaben.buchen'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['guthaben.gebucht'], hoert: ['zahlung.eingegangen'] },
  daten: [
    { tabelle: 'buchungen', personenbezug: 'user_id', zweck: 'Guthabenverwaltung', aufbewahrung: 'gesetzlich' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/guthaben (eigener Stand)
- POST /api/guthaben/kaufen
- POST /api/guthaben/buchung (guthaben.buchen)

**Tabellen** (Schema `guthaben`)
- buchungen (append-only, idempotent)

**UI:** Stand + Kaufen, Admin: Buchungen

**Config (zod):** Name der Währung, Kurs

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| buchungen | user_id | Guthabenverwaltung | gesetzlich |

## Events

Sendet:
- `guthaben.gebucht` → noch kein Hörer

Hört:
- `zahlung.eingegangen` ← `zahlung`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/hidden/coin`
- `skeletons/s4-community/backend/src/modules/core/payment (Coin-Teil)`

Snippets aus Reusable:
- [`guthaben-ledger-idempotent`](https://github.com/Saos-EBB/Reusable/tree/main/db/buchungen-nummern/guthaben-ledger-idempotent)
- [`append-only-tabelle-per-trigger`](https://github.com/Saos-EBB/Reusable/tree/main/db/trigger-constraints/append-only-tabelle-per-trigger)

## PR-Schritte

1. Manifest + Ledger + Port `guthaben.abbuchen(user, betrag, ref)`
2. Kauf über zahlung, Admin

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Stand nie negativ, auch bei 50 parallelen Abbuchungen
- Gleiche Referenz zweimal = eine Buchung

## Offen

–
