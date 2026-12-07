# Modul `kalender`

Gruppe: Arbeit und Automatisierung · Bauwelle 1 · Beleg: Nachr. 19 („ein Modul, nicht drei“), Nachr. 41 (#26), Nachr. 45 (tsdav)

Termine, Erinnerungen, iCal und CalDAV-Sync.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'kalender',
  version: '0.1.0',
  zweck: 'Termine, Erinnerungen, iCal und CalDAV-Sync.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Zeitzone (Default Europe/Vienna), Erinnerung vorher */ }),
  rechte: ['kalender.verwalten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['kalender.termin_angelegt', 'kalender.erinnerung'], hoert: ['automation.aktion'] },
  daten: [
    { tabelle: 'termine', personenbezug: 'teilnehmer, titel, ort', zweck: 'Terminplanung', aufbewahrung: 'Vorschlag 12 Monate nach Termin' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  secrets: ['CALDAV_*'],
  jobs: './jobs.ts', // Erinnerungen (Cron); CalDAV-Sync
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET/POST /api/kalender/termine
- GET /api/kalender/:token.ics

**Tabellen** (Schema `kalender`)
- termine
- erinnerungen
- verfuegbarkeit

**UI:** Kalenderansicht, Termin

**Config (zod):** Zeitzone (Default Europe/Vienna), Erinnerung vorher

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| termine | teilnehmer, titel, ort | Terminplanung | Vorschlag 12 Monate nach Termin |

## Events

Sendet:
- `kalender.termin_angelegt` → noch kein Hörer
- `kalender.erinnerung` → noch kein Hörer

Hört:
- `automation.aktion` ← `automation`

## Jobs und Secrets

- Jobs: Erinnerungen (Cron); CalDAV-Sync
- Secrets: `CALDAV_*`

## Quelle heute

- neu

Snippets aus Reusable:
- [`termine-in-kundenkalender-caldav`](https://github.com/Saos-EBB/Reusable/tree/main/backend/bots-integrationen/termine-in-kundenkalender-caldav)
- [`nachfass-cron-ohne-doppelte-aktionen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/nachfass-cron-ohne-doppelte-aktionen)

## PR-Schritte

1. Manifest + Termine + iCal-Export
2. Erinnerungen über Cron
3. CalDAV mit tsdav
4. Port `kalender.verfuegbar(personId, zeit)` für auftraege

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Erinnerung genau einmal
- Sommerzeitwechsel korrekt

## Offen

–
