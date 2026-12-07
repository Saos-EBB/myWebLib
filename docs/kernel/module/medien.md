# Modul `medien`

Gruppe: Arbeit und Automatisierung · Bauwelle 1 · Beleg: Nachr. 41 (#22)

Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: `katalog`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'medien',
  version: '0.1.0',
  zweck: 'Uploads, Prüfung (Magic Bytes), Bildvarianten, Auslieferung.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Speicher `datei` | `s3` (aws4fetch), max. Größe, erlaubte Typen */ }),
  rechte: ['medien.hochladen'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['medien.hochgeladen'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'medien', personenbezug: 'besitzer_id, ggf. Personen auf Bildern', zweck: 'Darstellung', aufbewahrung: 'bis Löschung durch Besitzer' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  secrets: ['optional S3_*'],
  jobs: './jobs.ts', // Varianten erzeugen (sharp, Queue)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/medien (medien.hochladen)
- GET /medien/:id/:variante

**Tabellen** (Schema `medien`)
- medien (id, besitzer, typ, varianten jsonb)

**UI:** Upload-Block, Admin: Medienliste

**Config (zod):** Speicher `datei` | `s3` (aws4fetch), max. Größe, erlaubte Typen

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| medien | besitzer_id, ggf. Personen auf Bildern | Darstellung | bis Löschung durch Besitzer |

## Events

Sendet:
- `medien.hochgeladen` → noch kein Hörer

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: Varianten erzeugen (sharp, Queue)
- Secrets: `optional S3_*`

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/media`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-images.service.ts`
- `skeletons/s4-community/backend/src/common/storage`

Snippets aus Reusable:
- [`upload-pruefung-magic-bytes`](https://github.com/Saos-EBB/Reusable/tree/main/backend/uploads-medien/upload-pruefung-magic-bytes)
- [`bildvarianten-sharp-srcset`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/build-auslieferung/bildvarianten-sharp-srcset)
- [`kundendateien-nur-aus-unterordner`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/kundendateien-nur-aus-unterordner)
- [`download-dateiname-sicher`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/download-dateiname-sicher)

## PR-Schritte

1. Manifest + Speicher-Schnittstelle (Datei zuerst)
2. Upload-Prüfung + Varianten-Job
3. S3 über aws4fetch statt aws-sdk (umbau-konzept)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Datei mit falschem Magic Byte → 400
- Pfad-Traversal im Namen wird abgewiesen
- sharp läuft nach `npm ci --ignore-scripts` (umbau-konzept npm-Maßnahme 2)

## Offen

–
