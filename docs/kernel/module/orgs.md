# Modul `orgs`

Gruppe: Community · Bauwelle 1 (Plan ziel-kernel.md) · Beleg: Nachr. 41 (#18)

Organisationen und Care (Betreuer, Mitglieder).

## Abhängigkeiten

- braucht: `profil`
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'orgs',
  version: '0.1.0',
  zweck: 'Organisationen und Care (Betreuer, Mitglieder).',
  braucht: ['profil'],
  nutzt: [],
  config: z.object({ /* Care an/aus */ }),
  rechte: ['orgs.verwalten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['orgs.mitglied_hinzugefuegt'], hoert: ['konto.geloescht', 'profil.geaendert'] },
  daten: [
    { tabelle: 'mitgliedschaften', personenbezug: 'user_id, rolle', zweck: 'Organisationsverwaltung', aufbewahrung: 'bis Austritt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/orgs
- POST /api/orgs/:id/mitglieder

**Tabellen** (Schema `orgs`)
- organisationen
- mitgliedschaften
- betreuung
- namen (Snapshot des Anzeigenamens aus `profil.geaendert`, profil hat keinen Port)

**UI:** Org-Seite, Mitglieder

**Config (zod):** Care an/aus

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| mitgliedschaften | user_id, rolle | Organisationsverwaltung | bis Austritt |

## Events

Sendet:
- `orgs.mitglied_hinzugefuegt` → noch kein Hörer

Hört:
- `konto.geloescht` ← `kernel`
- `profil.geaendert` ← `profil` (pflegt `namen`)

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/care (care.*, org.*)`

Snippets aus Reusable:
–

## PR-Schritte

1. Manifest + Tabellen
2. care und org zusammenführen, export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nur Org-Admin fügt Mitglieder hinzu

## Offen

–
