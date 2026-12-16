# Modul `board`

Gruppe: Community · Bauwelle 2 · Beleg: Nachr. 41 (#17)

**Gebaut** (Schritte 1 und 2, Stand 2026-12-16): Code in `module/board`, Details und Abweichungen in `module/board/AGENTS.md` und unten unter „Wie gebaut“.

Schwarzes Brett: Beiträge und Antworten.

## Abhängigkeiten

- braucht: `profil`
- nutzt, wenn aktiv: `moderation`, `orte`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'board',
  version: '0.1.0',
  zweck: 'Schwarzes Brett: Beiträge und Antworten.',
  braucht: ['profil'],
  nutzt: ['moderation', 'orte'],
  config: z.object({ /* Kategorien */ }),
  rechte: ['board.moderieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['board.antwort', 'board.gemeldet'], hoert: ['konto.geloescht'] },
  daten: [
    { tabelle: 'beitraege', personenbezug: 'user_id, text', zweck: 'Austausch', aufbewahrung: 'bis Löschung' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/board
- POST /api/board
- POST /api/board/:id/antwort

**Tabellen** (Schema `board`)
- beitraege
- antworten

**UI:** Liste, Beitrag

**Config (zod):** Kategorien

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| beitraege | user_id, text | Austausch | bis Löschung |

## Events

Sendet:
- `board.antwort` → `benachrichtigungen`, `suche`
- `board.gemeldet` → `moderation`

Hört:
- `konto.geloescht` ← `kernel`

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/board`

Snippets aus Reusable:
- [`keyset-pagination-opaker-cursor`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/keyset-pagination-opaker-cursor)

## PR-Schritte

1. Manifest + Tabellen + Routen
2. Meldung über moderation, export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Fremden Beitrag löschen → 403

## Wie gebaut

Weicht von der Skizze oben ab oder ergänzt sie:

- Routen: `GET /api/board` (`kategorie`, `vor`, `limit`), `GET /api/board/:id`, `POST /api/board`, `POST /api/board/:id/antwort`, `DELETE /api/board/:id`, `DELETE /api/board/antwort/:id`, `POST /api/board/:id/melden`.
- Tabellen: `beitraege`, `antworten`, dazu die Schnappschüsse `autoren` (aus `profil.geaendert`), `sperren` (aus `moderation.gesperrt`/`entsperrt`) und `zustimmungen`.
- Hört zusätzlich `profil.geaendert`, `moderation.gesperrt`, `moderation.entsperrt`. `nutzt: moderation` (Port `moderation.gruende`); `orte` ist eingebunden: Beiträge können einen Ort tragen (`ort_id`, `ort_name`), `GET /api/board?ort=&km=` filtert über den Port `orte.im_umkreis` (ohne orte 400, ohne Filter unverändert).
- Config: `kategorien`, `laufzeitTage` (beide zur Laufzeit änderbar), `beitraegeProStunde`, `antwortenProStunde`, `umkreisKm` (Standard 20, nicht zur Laufzeit änderbar).
- `moderation` legt aus `board.gemeldet` eine Meldung mit `quelle = 'board'` an, `benachrichtigungen` aus `board.antwort` eine Benachrichtigung für den Autor.
- Nicht gebaut: „Zettel abreißen“ (Kontaktanfrage im Chat, ersetzt durch Antworten), Sichtbarkeit nach Umkreis um den Wohnort, Wortfilter, Blockliste, Schutz-Markierung, Bearbeiten, Bilder, Löschjob für abgelaufene Beiträge.

## Offen

–
