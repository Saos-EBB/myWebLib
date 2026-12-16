# Modul `automation`

Gruppe: Arbeit und Automatisierung · Bauwelle 2 · Beleg: Nachr. 11 (Feedback-Schleife), Nachr. 19, umbau-konzept „Modul-Kandidat: automation“

Motor: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet).

## Abhängigkeiten

- braucht: `llm`
- nutzt, wenn aktiv: `kontakt` (Port `anfrage_lesen`, liest den Text einer Anfrage)
- wird gebraucht von: `mail-eingang`, `auftraege`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.ports`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'automation',
  version: '0.1.0',
  zweck: 'Motor: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet).',
  braucht: ['llm'],
  nutzt: ['kontakt'],
  config: z.object({ /* Regeln (erst Regex, Modell nur wo nötig), Kategorien, Prompts je Kategorie; `pruefJeder` (`null` = kein Prüfset, Betreiber setzt es je Kunde), `laeufeTage`, `labelsTage` */ }),
  rechte: ['automation.regeln', 'automation.korrigieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['automation.eingestuft', 'automation.aktion'], hoert: ['kontakt.anfrage_eingegangen'] },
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
- `kontakt.anfrage_eingegangen` ← `kontakt` (Event trägt nur die ID, den Text liest der Port `kontakt.anfrage_lesen`)

`mail-eingang.eingegangen` hört automation **nicht**: Events tragen nur IDs, und `automation` müsste den Mailtext über einen Port von `mail-eingang` lesen. Das wäre ein gegenseitiges `nutzt` (`mail-eingang` braucht `automation`) und damit ein Zyklus. Stattdessen ruft `mail-eingang` den Port `automation.ausloesen` auf (siehe unten).

## Ports

- `ausloesen { quelle, ref, text, erzeugen? } → { lauf, kategorie, verfahren, entwurf }`: Auslöser von außen (`mail-eingang`, `auftraege`). Gleiche `(quelle, ref)` ergibt den vorhandenen Lauf ohne zweiten Modellaufruf (`entwurf` dann `null`). Der Entwurf geht nur als Rückgabe zurück und wird nicht gespeichert.
- `korrigieren { lauf, kategorie, text } → { label }`: menschliche Korrektur für Aufrufer, die den Text haben. Der Text muss zum Hash des Laufs passen.

Gebaut als Stand 0.1.0, siehe `module/automation/AGENTS.md`.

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
