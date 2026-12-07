# Modul `studio`

Gruppe: Owner · Bauwelle 2 · Beleg: Nachr. 43 (studio), Nachr. 45 (Puck)

Owner-Tools: Inhalte, Bilder, Layout aus Liste, Tokens im Rahmen. Entwurf → Vorschau → Freigeben, alte Versionen zum Zurückrollen.

## Abhängigkeiten

- braucht: `inhalte`
- nutzt, wenn aktiv: `medien`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'studio',
  version: '0.1.0',
  zweck: 'Owner-Tools: Inhalte, Bilder, Layout aus Liste, Tokens im Rahmen.',
  braucht: ['inhalte'],
  nutzt: ['medien'],
  config: z.object({ /* welche Tokens/Layouts der Owner ändern darf (Grenzen) */ }),
  rechte: ['studio.bearbeiten', 'studio.freigeben'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['studio.freigegeben'], hoert: [] },
  daten: [
    { tabelle: 'entwuerfe', personenbezug: 'autor_id', zweck: 'Änderungsverlauf', aufbewahrung: 'Vorschlag 12 Monate' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET/PUT /api/studio/entwuerfe/:pfad
- GET /api/studio/vorschau/:id
- POST /api/studio/freigeben/:id
- POST /api/studio/zurueck/:version

**Tabellen** (Schema `studio`)
- entwuerfe
- versionen

**UI:** Editor (Puck), Vorschau, Versionen

**Config (zod):** welche Tokens/Layouts der Owner ändern darf (Grenzen)

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| entwuerfe | autor_id | Änderungsverlauf | Vorschlag 12 Monate |

## Events

Sendet:
- `studio.freigegeben` → `inhalte`

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s2-product/web/src/studio.ts`
- neu

Snippets aus Reusable:
- [`seiten-editor-puck`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/bausteine-widgets/seiten-editor-puck)

## PR-Schritte

1. Manifest + Entwürfe/Versionen
2. Puck-Editor mit den Blöcken aus inhalte
3. Vorschau + Freigabe + Zurückrollen
4. Tokens im Rahmen (Kontrastprüfung)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Owner kann keinen Code und kein Modul an/aus schalten (Nachr. 43)
- Token außerhalb des Rahmens → abgelehnt
- Fremder Block-Typ → abgelehnt

## Offen

- Umfang „Was soll der Owner können?“ bestätigen (Nachr. 43 Vorschlag)
