# Modul `suche`

Gruppe: Arbeit und Automatisierung · Bauwelle 1 · Beleg: Nachr. 41 (#28)

Volltextsuche über Module: Trigram in Postgres, BM25 für Texte.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'suche',
  version: '0.1.0',
  zweck: 'Volltextsuche über Module: Trigram in Postgres, BM25 für Texte.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* welche Module indexiert werden */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: [], hoert: ['katalog.produkt_geaendert', 'inhalte.seite_geaendert', 'board.antwort'] },
  daten: [
    { tabelle: 'index', personenbezug: 'abhängig vom Quellmodul', zweck: 'Suche', aufbewahrung: 'wie Quellmodul' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // Neuaufbau
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/suche?q=

**Tabellen** (Schema `suche`)
- index (modul, ref_id, text, sichtbarkeit)

**UI:** Suchfeld-Block, Trefferliste

**Config (zod):** welche Module indexiert werden

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| index | abhängig vom Quellmodul | Suche | wie Quellmodul |

## Events

Sendet:
–

Hört:
- `katalog.produkt_geaendert` ← `katalog`
- `inhalte.seite_geaendert` ← `inhalte`
- `board.antwort` ← `board`

## Jobs und Secrets

- Jobs: Neuaufbau
- Secrets: –

## Quelle heute

- neu

Snippets aus Reusable:
- [`partielle-indizes-und-trigram-suche`](https://github.com/Saos-EBB/Reusable/tree/main/db/indizes-abfragen/partielle-indizes-und-trigram-suche)
- [`bm25-suche-deutsch-englisch`](https://github.com/Saos-EBB/Reusable/tree/main/llm/suche-rag/bm25-suche-deutsch-englisch)
- [`suche-messen-statt-raten`](https://github.com/Saos-EBB/Reusable/tree/main/llm/benchmarks/suche-messen-statt-raten)

## PR-Schritte

1. Manifest + Index-Tabelle + Trigram
2. Events füllen den Index
3. BM25

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Treffer nur mit Leserecht des Nutzers
- konto.geloescht entfernt Index-Einträge

## Offen

–

## Wie gebaut (Abweichungen vom Entwurf, es gilt die Codebase)

- Tabelle heißt `eintraege` (`index` ist ein SQL-Schlüsselwort), dazu `terme` für BM25. Aufbewahrung `bis-loeschung` (der Kernel kennt nur `gesetzlich`, `bis-loeschung`, `{tage}`).
- `inhalte.seite_geaendert` trägt keinen Text. Darum meldet jede Quelle den Port `<quelle>.suchindex` (Vertrag: `module/suche/AGENTS.md`); das Event ist nur der Auslöser, suche fragt den aktuellen Stand ab.
- Hörer für `katalog.produkt_geaendert` und `board.antwort` kommen mit den Modulen `katalog` und `board` (je eine Hörer-Zeile plus Eintrag in `nutzt`), weil es sie und ihre Event-Schemas noch nicht gibt.
- Neuaufbau ohne Cron (ein Zeitpunkt wäre ein Saos-Wert), ausgelöst über `POST /api/suche/neuaufbau` (Recht `suche.verwalten`).
