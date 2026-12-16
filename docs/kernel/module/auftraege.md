# Modul `auftraege`

Gruppe: Arbeit und Automatisierung · Bauwelle 2 (Plan ziel-kernel.md) · Beleg: Nachr. 13 und 15 (Trennung Einstufen/Zuweisen, verbotene Daten), umbau-konzept „Aufträge sortieren + verteilen“

Aufträge einstufen (KI) und nach Regeln verteilen (keine KI), Warnung bei Unterbelegung.

## Abhängigkeiten

- braucht: `automation`
- nutzt, wenn aktiv: `kalender`
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.einstellungen`, `ctx.ports`

**Gebaut (N-auftraege), Abweichungen vom Entwurf unten:** Stand und Begründungen in `docs/plan/status/N-auftraege.md`, Beschreibung des Moduls in `module/auftraege/AGENTS.md`. Der Entwurf unten bleibt als Beleg stehen.

1. Einstufen ruft den Port `automation.ausloesen` (`quelle = auftraege`, `ref = Auftrags-ID`), kein Hörer `automation.eingestuft`: das Event trägt keinen Text.
2. Zusätzlich: Tabelle `personen` (Team), Recht `auftraege.bearbeiten` (zugewiesene Person: zurückgeben, abschließen), Routen `abschliessen`, `kategorie`, `meine`, `:id`, `:id/verlauf`, `team`. Die Route heißt `zurueckgeben`.
3. `config`: `reihenfolge`, `anforderungen` (beide per `laufzeit` änderbar), `aufbewahrungTage` (Standard `null`, Saos-Wert). Hört `konto.geloescht` statt `automation.eingestuft`.

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'auftraege',
  version: '0.1.0',
  zweck: 'Aufträge einstufen (KI) und nach Regeln verteilen (keine KI), Warnung bei Unterbelegung.',
  braucht: ['automation'],
  nutzt: ['kalender'],
  config: z.object({ /* Regelreihenfolge: Qualifikation → verfügbar → wenigste offene → reihum */ }),
  rechte: ['auftraege.verwalten', 'auftraege.regeln'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['auftraege.zugewiesen', 'auftraege.abgeschlossen', 'auftraege.engpass'], hoert: ['automation.eingestuft'] },
  daten: [
    { tabelle: 'zuweisungen', personenbezug: 'person_id, regel', zweck: 'Arbeitsverteilung', aufbewahrung: 'Frist aus config' },
    { tabelle: 'qualifikationen', personenbezug: 'person_id, qualifikation', zweck: 'fachliche Voraussetzung', aufbewahrung: 'bis Austritt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // Engpass-Prüfung (täglich)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET/POST /api/auftraege
- POST /api/auftraege/:id/zuruecktgeben
- POST /api/auftraege/:id/umhaengen

**Tabellen** (Schema `auftraege`)
- auftraege
- qualifikationen
- zuweisungen (mit Grund)

**UI:** Auftragsliste, Begründung je Zuweisung, Tauschen mit Grund, Admin: Regeln

**Config (zod):** Regelreihenfolge: Qualifikation → verfügbar → wenigste offene → reihum

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| zuweisungen | person_id, regel | Arbeitsverteilung | Frist aus config |
| qualifikationen | person_id, qualifikation | fachliche Voraussetzung | bis Austritt |

## Events

Sendet:
- `auftraege.zugewiesen` → noch kein Hörer
- `auftraege.abgeschlossen` → `rechnungen`
- `auftraege.engpass` → noch kein Hörer

Hört:
- `automation.eingestuft` ← `automation`

## Jobs und Secrets

- Jobs: Engpass-Prüfung (täglich)
- Secrets: –

## Quelle heute

- neu

Snippets aus Reusable:
- [`skip-locked-zuteilung`](https://github.com/Saos-EBB/Reusable/tree/main/db/sperren-nebenlaeufigkeit/skip-locked-zuteilung)
- [`smooth-weighted-round-robin`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/zahlen-statistik/smooth-weighted-round-robin)
- [`zustandsautomat-als-uebergangstabelle`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entwurfsmuster/zustandsautomat-als-uebergangstabelle)

## PR-Schritte

1. Manifest + Tabellen + Zuweisung nach Regeln
2. Einstufen über automation
3. Zurückgeben/Umhängen + Begründung
4. Engpass-Warnung

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Schema enthält keine Leistungsdaten, Tempo, Bewertungen, Annahmequoten (Strukturtest)
- Jede Zuweisung hat einen Grund

## Offen

- Vor Verkauf prüfen: AI Act Anhang III Nr. 4, ArbVG § 96/96a (umbau-konzept)
