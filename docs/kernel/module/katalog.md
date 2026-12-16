# Modul `katalog`

Gruppe: Verkaufen · Bauwelle 2 · Beleg: Nachr. 41 (#3), Nachr. 39 Punkt 1–2 (S3-Shop zerlegen, Shop nur einmal)

Produkte, Varianten, Bilder, Preise, CSV-Import.

## Abhängigkeiten

- braucht: `medien`
- nutzt, wenn aktiv: –
- wird gebraucht von: `bestellung`, `bewertungen`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'katalog',
  version: '0.1.0',
  zweck: 'Produkte, Varianten, Bilder, Preise, CSV-Import.',
  braucht: ['medien'],
  nutzt: [],
  config: z.object({ /* Währung, Steuersätze, Bestandswarnung ab */ }),
  rechte: ['katalog.bearbeiten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['katalog.produkt_geaendert', 'katalog.bestand_niedrig'], hoert: ['bestellung.aufgegeben'] },
  daten: [
    { tabelle: 'produkte', personenbezug: 'keine', zweck: 'Sortiment', aufbewahrung: 'unbegrenzt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/katalog/produkte (öffentlich, Keyset)
- GET /api/katalog/produkte/:slug
- POST/PUT /api/katalog/produkte (katalog.bearbeiten)
- POST /api/katalog/import (CSV)

**Tabellen** (Schema `katalog`)
- produkte
- varianten
- produktbilder (nur medien-ID)

**UI:** Produktliste und -seite (SSR für SEO), Admin: Produkte, Varianten, Import

**Config (zod):** Währung, Steuersätze, Bestandswarnung ab

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| produkte | keine | Sortiment | unbegrenzt |

## Events

Sendet:
- `katalog.produkt_geaendert` → `suche`
- `katalog.bestand_niedrig` → noch kein Hörer

Hört:
- `bestellung.aufgegeben (Bestand)` ← `bestellung`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s3-shop/backend/src/modules/core/shop/shop.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-variants.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-images.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-csv.ts`
- `skeletons/s4-community/backend/src/modules/core/shop`
- `skeletons/s2-product/api/src/shop.service.ts (Produkte)`

Snippets aus Reusable:
- [`keyset-pagination-opaker-cursor`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/keyset-pagination-opaker-cursor)
- [`partielle-indizes-und-trigram-suche`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/partielle-indizes-und-trigram-suche)
- [`bildvarianten-sharp-srcset`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/build-auslieferung/bildvarianten-sharp-srcset)

## PR-Schritte

1. Manifest + Tabellen + Lesen (Keyset)
2. Admin-CRUD + CSV-Import
3. Port `katalog.preis(variantenId)` für bestellung
4. S3- und S4-Shop-Katalog zusammenführen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Preis kommt immer aus dem Katalog, nie vom Client
- CSV mit kaputter Zeile → Fehlerliste, nichts importiert

## Offen

–

## Ergänzung U-s2: Optionen, Merkmale, Pfand

- Produkt: `optionen` (0–5, je `{ schluessel, label, werte: 1–12 × { wert, label, farbe? } }`) und `pfandCent` (`null` = kein Pfand). Variante: `merkmale` `{ schluessel: wert }`.
- Hat ein Produkt Optionen, nennt jede Variante jede Option genau einmal mit vorhandenem Wert (sonst 400); gleiche Merkmale zweimal sind 409. Optionen eines Produkts mit Varianten lassen sich nur ändern, wenn alle Varianten danach noch passen (sonst 409). Produkte ohne Optionen behalten flache Varianten.
- `PUT /api/katalog/produkte/:id`: `optionen` und `pfandCent` weggelassen = unverändert, `pfandCent: null` entfernt das Pfand. Das CSV kennt beide nicht.
- Öffentlich und Admin liefern `optionen`, `pfandCent` und je Variante `merkmale`. Die Produktseite `/katalog/:slug` zeigt das Pfand als eigene Zeile. Port `preis`: je Position `pfandCent`.
- Migration `sql/002.sql`.
