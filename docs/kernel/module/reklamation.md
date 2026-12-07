# Modul `reklamation`

Gruppe: Verkaufen · Bauwelle 4 · Beleg: Nachr. 41 (#8)

Reklamationsfälle zu Bestellungen, Erstattung anstoßen.

## Abhängigkeiten

- braucht: `bestellung`
- nutzt, wenn aktiv: `medien`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'reklamation',
  version: '0.1.0',
  zweck: 'Reklamationsfälle zu Bestellungen, Erstattung anstoßen.',
  braucht: ['bestellung'],
  nutzt: ['medien'],
  config: z.object({ /* Frist für Reklamationen in Tagen */ }),
  rechte: ['reklamation.bearbeiten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['reklamation.eroeffnet', 'reklamation.erstattung_angefordert'], hoert: ['zahlung.erstattet'] },
  daten: [
    { tabelle: 'faelle', personenbezug: 'name, email, beschreibung, fotos (medien-ID)', zweck: 'Gewährleistung', aufbewahrung: 'Frist aus config' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/reklamation (Bestell-Token)
- GET /api/reklamation (reklamation.bearbeiten)
- POST /api/reklamation/:id/erstatten

**Tabellen** (Schema `reklamation`)
- faelle
- nachrichten

**UI:** Formular zum Bestell-Link, Admin: Fälle

**Config (zod):** Frist für Reklamationen in Tagen

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| faelle | name, email, beschreibung, fotos (medien-ID) | Gewährleistung | Frist aus config |

## Events

Sendet:
- `reklamation.eroeffnet` → noch kein Hörer
- `reklamation.erstattung_angefordert` → `zahlung`

Hört:
- `zahlung.erstattet` ← `zahlung`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s3-shop/backend/src/modules/core/shop/shop-cases.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-refund.service.ts`

Snippets aus Reusable:
- [`sql-guarded-statusuebergang`](https://github.com/Saos-EBB/Reusable/tree/main/db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang)

## PR-Schritte

1. Manifest + Fall anlegen über Bestell-Token
2. Admin + Erstattung per Event an zahlung

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Fremder Bestell-Token → 404
- Erstattung nur einmal pro Fall

## Offen

–
