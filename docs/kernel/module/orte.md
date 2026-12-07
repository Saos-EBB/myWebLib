# Modul `orte`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#20 orte, #25)

Städte, Umkreissuche mit PostGIS.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'orte',
  version: '0.1.0',
  zweck: 'Städte, Umkreissuche mit PostGIS.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Land, Datenquelle */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: [], hoert: [] },
  daten: [
    { tabelle: 'orte', personenbezug: 'keine', zweck: 'Ortsdaten', aufbewahrung: 'unbegrenzt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/orte/suche?q=
- Port `orte.im_umkreis(punkt, km)`

**Tabellen** (Schema `orte`)
- orte (PostGIS)

**UI:** Ort-Auswahl-Block

**Config (zod):** Land, Datenquelle

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| orte | keine | Ortsdaten | unbegrenzt |

## Events

Sendet:
–

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/cities`

Snippets aus Reusable:
- [`postgis-umkreissuche`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/postgis-umkreissuche)
- [`standort-raster-gegen-einkreisen`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/standort-raster-gegen-einkreisen)
- [`suche-ohne-privatsphaere-orakel`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/suche-ohne-privatsphaere-orakel)

## PR-Schritte

1. Manifest + Migration mit `CREATE EXTENSION postgis` (braucht Migrator-Recht, siehe Offen)
2. Suche + Port

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Umkreis liefert gerasterte Entfernung, nicht exakt

## Offen

- CREATE EXTENSION braucht Rechte über dem Modul-Schema: im Kernel-Init statt in der Modul-Migration?
