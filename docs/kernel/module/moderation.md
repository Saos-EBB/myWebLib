# Modul `moderation`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#19)

Meldungen, Strikes, Sperren, Wortfilter.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'moderation',
  version: '0.1.0',
  zweck: 'Meldungen, Strikes, Sperren, Wortfilter.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Schwellen, Wortliste */ }),
  rechte: ['moderation.bearbeiten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['moderation.gesperrt'], hoert: ['chat.gemeldet', 'board.gemeldet', 'bewertungen.eingegangen'] },
  daten: [
    { tabelle: 'meldungen', personenbezug: 'melder_id, gemeldeter_id, grund', zweck: 'Schutz der Community', aufbewahrung: 'Vorschlag 12 Monate' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // Auto-Sperre nach Meldungen prüfen
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/moderation/meldung
- GET /api/moderation/meldungen (moderation.bearbeiten)
- POST /api/moderation/sperre

**Tabellen** (Schema `moderation`)
- meldungen
- strikes
- sperren

**UI:** Admin: Meldungen, Sperren

**Config (zod):** Schwellen, Wortliste

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| meldungen | melder_id, gemeldeter_id, grund | Schutz der Community | Vorschlag 12 Monate |

## Events

Sendet:
- `moderation.gesperrt` → `chat`, `matching`

Hört:
- `chat.gemeldet` ← `chat`
- `board.gemeldet` ← `board`
- `bewertungen.eingegangen` ← `bewertungen`

## Jobs und Secrets

- Jobs: Auto-Sperre nach Meldungen prüfen
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/moderation`

Snippets aus Reusable:
- [`auto-sperre-nach-meldungen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/auto-sperre-nach-meldungen)
- [`wortfilter-mit-leetspeak-normalisierung`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/text-verarbeitung/wortfilter-mit-leetspeak-normalisierung)

## PR-Schritte

1. Manifest + Tabellen + Melden
2. Sperren + Auto-Sperre-Job
3. Port `moderation.text_pruefen(text)`

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Gesperrt sendet Event, chat/matching reagieren
- Wortfilter erkennt Leetspeak

## Offen

–
