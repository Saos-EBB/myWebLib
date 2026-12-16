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
- `matching.treffer` → `benachrichtigungen` (je beteiligter Person ein Event)

Hört:
- `konto.geloescht` ← `kernel`
- `moderation.gesperrt` ← `moderation`
- `moderation.entsperrt` ← `moderation`
- `profil.geaendert` ← `profil`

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

## Wie gebaut (Stand N-matching)

Code: `module/matching`, Details in dessen `AGENTS.md`. Abweichungen von der Spec (die Codebase gilt):

- Hört zusätzlich `moderation.entsperrt` und speichert `bis` aus `moderation.gesperrt`: Moderation sperrt zeitlich und hebt auf, sonst bliebe jemand für immer unsichtbar.
- `profil` hat keinen Port. Der Snapshot `{ id, anzeigename, bildMedienId, sichtbarkeit }` kommt per Event `profil.geaendert` in `kandidaten`; wer vor dem Einschalten von matching ein Profil angelegt hat, erscheint erst nach der nächsten Profiländerung.
- Tabellen: neben `swipes` und `treffer` noch `kandidaten`, `standort`, `sperren` (alle personenbezogen, alle `bis-loeschung`).
- Routen zusätzlich: `GET /api/matching/treffer` (Trefferliste, ohne Gesperrte und Private) und `PUT /api/matching/ort` (eigener Ort für den Umkreis, nur mit `orte`).
- Config: `deckGroesse` (6), `umkreisKm` (20), `skipTage` (30). Werte aus S4. `skipTage` steht nicht in der Spec, ohne es wäre ein übersprungenes Profil für immer weg.
- `matching.treffer` geht je Person einmal (`{ trefferId, userId, mitId }`), weil `benachrichtigungen` je Event genau einen Empfänger kennt.
- Port `orte.im_umkreis` wie in `module/orte` gebaut: `{ punkt: { ortId }, km, max }`, `ortId` ist ganzzahlig. Nur `src/umkreis.ts` kennt ihn.
- Nicht gebaut: Swipe-Limit je Tag und Premium (Saos-Wert, braucht Abo aus `zahlung`), Blockieren (kein Kernel-Modul besitzt es), Interessen-Score/Alter/Geschlecht (`profil` hat die Felder nicht), Unterhaltung beim Treffer (Sache von `chat`), Swipes zurücksetzen, Redis.
