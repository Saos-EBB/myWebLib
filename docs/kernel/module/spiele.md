# Modul `spiele`

**Stand: gebaut (`module/spiele`, Plan [N-spiele](../../plan/status/N-spiele.md)).** Der Abschnitt „Manifest (Entwurf)“ unten ist der ursprüngliche Entwurf; was gebaut ist, steht in `module/spiele/AGENTS.md`. Abweichungen vom Entwurf: Rechte `spiele.moderieren`; Events zusätzlich `spiele.beef_angefragt`, `spiele.beef_angenommen`, `spiele.beef_beendet`; Hörer zusätzlich `profil.geaendert` (Anzeigename-Snapshot); Jobs `beef-fristen` und `einsatz-abgleich` (Jobnamen nur `a-z0-9-`); Tabellen `profile`, `beefs`, `beef_stimmen`, `beef_kommentare`, `beef_spiele`, `badges`, `zaehne`, `ketten`, `exil`, `auszahlungen`; Ports `guthaben.abbuchen`/`guthaben.gutschreiben` (neu in `guthaben`). Geldwerte (`einsatz`, `aufteilung`, `kommentarBonus`) sind `null`, `wetten` ist aus (rechtlich offen).

Gruppe: Community · Bauwelle 2 · Beleg: Nachr. 41 (#21): „der Rest ist Spielerei und kommt nach spiele“

Spielerei: Beef, Teeth, Badges.

## Abhängigkeiten

- braucht: `profil`, `guthaben`
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.ports.guthaben`, `ctx.echtzeit`, `ctx.einstellungen`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'spiele',
  version: '0.1.0',
  zweck: 'Spielerei: Beef, Teeth, Badges.',
  braucht: ['profil', 'guthaben'],
  nutzt: [],
  config: z.object({ /* welche Spiele aktiv */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['spiele.badge_verliehen'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'badges', personenbezug: 'user_id', zweck: 'Spielstand', aufbewahrung: 'bis Kontolöschung' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- /api/spiele/beef/…
- /api/spiele/teeth/…
- /api/spiele/badges

**Tabellen** (Schema `spiele`)
- beef_*
- teeth_*
- badges

**UI:** Spiele-Seiten

**Config (zod):** welche Spiele aktiv

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| badges | user_id | Spielstand | bis Kontolöschung |

## Events

Sendet:
- `spiele.badge_verliehen` → noch kein Hörer

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: `beef-fristen` (jede Minute), `einsatz-abgleich` (alle 5 Minuten)
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/hidden/beef`
- `skeletons/s4-community/backend/src/modules/hidden/teeth`
- `skeletons/s4-community/backend/src/modules/hidden/badge`

Snippets aus Reusable:
- [`elo-aus-ereignissen-mit-wasserzeichen`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/zahlen-statistik/elo-aus-ereignissen-mit-wasserzeichen)

## PR-Schritte

1. Manifest + badges
2. teeth
3. beef (2400 Zeilen, eigener PR-Stapel)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Einsatz bucht über guthaben-Port, nie direkt

## Offen

–
