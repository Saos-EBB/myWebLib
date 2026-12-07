# Modul `matching`

Gruppe: Community · Bauwelle 2 · Beleg: Nachr. 41 (#16)

Entdecken/Swipen, gegenseitige Treffer.

## Abhängigkeiten

- braucht: `profil`
- nutzt, wenn aktiv: `orte`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'matching',
  version: '0.1.0',
  zweck: 'Entdecken/Swipen, gegenseitige Treffer.',
  braucht: ['profil'],
  nutzt: ['orte'],
  config: z.object({ /* Deck-Größe, Umkreis */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['matching.treffer'], hoert: ['konto.geloescht', 'moderation.gesperrt'] },
  daten: [
    { tabelle: 'swipes', personenbezug: 'user_id, ziel_id', zweck: 'Treffer berechnen', aufbewahrung: 'bis Kontolöschung' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/matching/deck
- POST /api/matching/swipe

**Tabellen** (Schema `matching`)
- swipes
- treffer

**UI:** Deck, Trefferliste

**Config (zod):** Deck-Größe, Umkreis

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| swipes | user_id, ziel_id | Treffer berechnen | bis Kontolöschung |

## Events

Sendet:
- `matching.treffer` → `benachrichtigungen`

Hört:
- `konto.geloescht` ← `kernel`
- `moderation.gesperrt` ← `moderation`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/matching`

Snippets aus Reusable:
- [`suche-ohne-privatsphaere-orakel`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/suche-ohne-privatsphaere-orakel)

## PR-Schritte

1. Manifest + Tabellen
2. Deck ohne Redis-Cache (In-Memory pro Prozess)
3. export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Gesperrte erscheinen nicht im Deck
- Treffer nur bei gegenseitigem Like

## Offen

–
