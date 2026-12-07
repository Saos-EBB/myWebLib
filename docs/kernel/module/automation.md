# Modul `automation`

Gruppe: Arbeit und Automatisierung · Bauwelle 2 · Beleg: Nachr. 11 (Feedback-Schleife), Nachr. 19, umbau-konzept „Modul-Kandidat: automation“

Motor: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet).

## Abhängigkeiten

- braucht: `llm`
- nutzt, wenn aktiv: –
- wird gebraucht von: `mail-eingang`, `auftraege`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'automation',
  version: '0.1.0',
  zweck: 'Motor: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet).',
  braucht: ['llm'],
  nutzt: [],
  config: z.object({ /* Regeln (erst Regex, Modell nur wo nötig), Kategorien, Prompts je Kategorie */ }),
  rechte: ['automation.regeln', 'automation.korrigieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['automation.eingestuft', 'automation.aktion'], hoert: ['mail-eingang.eingegangen', 'kontakt.anfrage_eingegangen'] },
  daten: [
    { tabelle: 'laeufe', personenbezug: 'Referenz-IDs, kein Klartext', zweck: 'Nachvollziehbarkeit', aufbewahrung: 'Vorschlag 90 Tage' },
    { tabelle: 'labels', personenbezug: 'Text des Falls', zweck: 'Einstufung verbessern', aufbewahrung: 'Frist aus config' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // nächtlicher Bench: Kandidat gegen aktiv, nur auf Prüfset
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET/PUT /api/automation/regeln
- POST /api/automation/korrektur

**Tabellen** (Schema `automation`)
- regeln
- laeufe
- labels (beispiel | pruefung, fest nach ID)
- prompt_versionen

**UI:** Admin: Regeln, Läufe, Korrigieren

**Config (zod):** Regeln (erst Regex, Modell nur wo nötig), Kategorien, Prompts je Kategorie

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| laeufe | Referenz-IDs, kein Klartext | Nachvollziehbarkeit | Vorschlag 90 Tage |
| labels | Text des Falls | Einstufung verbessern | Frist aus config |

## Events

Sendet:
- `automation.eingestuft` → `auftraege`
- `automation.aktion` → `mail-eingang`, `kalender`

Hört:
- `mail-eingang.eingegangen` ← `mail-eingang`
- `kontakt.anfrage_eingegangen` ← `kontakt`

## Jobs und Secrets

- Jobs: nächtlicher Bench: Kandidat gegen aktiv, nur auf Prüfset
- Secrets: –

## Quelle heute

- neu (Vorlage: instantJobbot lib/filter-streit.ts, filter-model-bench.ts)

Snippets aus Reusable:
- [`strategie-mit-vorgelagerten-gates`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entwurfsmuster/strategie-mit-vorgelagerten-gates)
- [`bench-skripte-fuer-modelle`](https://github.com/Saos-EBB/Reusable/tree/main/llm/benchmarks/bench-skripte-fuer-modelle)
- [`stoppbarer-lauf-mit-abortcontroller`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/stoppbarer-lauf-mit-abortcontroller)

## PR-Schritte

1. Manifest + Regeln + Lauf (Auslöser per Event)
2. Einstufen: Regex → llm-Port
3. Korrektur = Label, feste Aufteilung
4. Nacht-Bench, nur Besseres wird aktiv

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nie auf eigenen Urteilen lernen (Nachr. 11)
- Prüfset nie als Beispiel
- Schlechterer Kandidat bleibt inaktiv

## Offen

–
