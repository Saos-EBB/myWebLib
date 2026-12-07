# Modul `profil`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#2), Nachr. 39 Punkt 4 (Kernel besitzt users, Module nur ID/Snapshot)

Öffentliches Profil zum Konto: Anzeigename, Bild, Texte, Sichtbarkeit.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: `medien`, `orte`
- wird gebraucht von: `chat`, `matching`, `board`, `orgs`, `spiele`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'profil',
  version: '0.1.0',
  zweck: 'Öffentliches Profil zum Konto: Anzeigename, Bild, Texte, Sichtbarkeit.',
  braucht: [],
  nutzt: ['medien', 'orte'],
  config: z.object({ /* Pflichtfelder, Sichtbarkeit Default */ }),
  rechte: ['profil.moderieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['profil.geaendert'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'profile', personenbezug: 'anzeigename, bild, freitext, ort', zweck: 'Darstellung in der Community', aufbewahrung: 'bis Kontolöschung' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/profil/:id
- PUT /api/profil (eigenes)

**Tabellen** (Schema `profil`)
- profile (user_id, anzeigename, bild_medien_id, felder jsonb)

**UI:** Profilseite, Bearbeiten

**Config (zod):** Pflichtfelder, Sichtbarkeit Default

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| profile | anzeigename, bild, freitext, ort | Darstellung in der Community | bis Kontolöschung |

## Events

Sendet:
- `profil.geaendert` → noch kein Hörer

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/profile`

Snippets aus Reusable:
- [`snapshot-statt-fremdschluessel`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entscheidungen/snapshot-statt-fremdschluessel)

## PR-Schritte

1. Manifest + Tabelle + Port `profil.snapshot(userId)`
2. Seiten + Bild über medien
3. export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Fremdes Profil bearbeiten → 403
- konto.geloescht entfernt Profil

## Offen

–
