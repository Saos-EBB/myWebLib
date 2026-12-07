# Modul `bewertungen`

Gruppe: Verkaufen · Bauwelle 3 · Beleg: Nachr. 39 (#9, Quelle S3/S4), Nachr. 41 (#9)

Produktbewertungen mit Freigabe.

## Abhängigkeiten

- braucht: `katalog`
- nutzt, wenn aktiv: `moderation`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'bewertungen',
  version: '0.1.0',
  zweck: 'Produktbewertungen mit Freigabe.',
  braucht: ['katalog'],
  nutzt: ['moderation'],
  config: z.object({ /* Freigabe vor Anzeige an/aus */ }),
  rechte: ['bewertungen.freigeben'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['bewertungen.eingegangen'], hoert: [] },
  daten: [
    { tabelle: 'bewertungen', personenbezug: 'anzeigename, text, user_id', zweck: 'Bewertung anzeigen', aufbewahrung: 'bis Löschung durch Person' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/bewertungen/:produktId (öffentlich)
- POST /api/bewertungen (Bestell-Token oder Konto)
- POST /api/bewertungen/:id/freigeben

**Tabellen** (Schema `bewertungen`)
- bewertungen

**UI:** Bewertungs-Block auf Produktseite, Admin: Freigabe

**Config (zod):** Freigabe vor Anzeige an/aus

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| bewertungen | anzeigename, text, user_id | Bewertung anzeigen | bis Löschung durch Person |

## Events

Sendet:
- `bewertungen.eingegangen` → `moderation`

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s3-shop/backend/src/modules/core/shop/shop.service.ts (Reviews)`
- `skeletons/s3-shop/backend/src/modules/core/shop/dto/create-review.dto.ts`

Snippets aus Reusable:
- [`wortfilter-mit-leetspeak-normalisierung`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/text-verarbeitung/wortfilter-mit-leetspeak-normalisierung)

## PR-Schritte

1. Manifest + Tabelle + Lesen/Schreiben
2. Freigabe + Wortfilter + export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nur Käufer der Bestellung dürfen bewerten
- Unfreigegebene Bewertung nicht öffentlich

## Offen

–
