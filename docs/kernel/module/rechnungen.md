# Modul `rechnungen`

Gruppe: Verkaufen · Bauwelle 1 · Beleg: Nachr. 19 („rechtlich das heikelste“), Nachr. 27 (Manifest-Beispiel), Nachr. 41 (#5)

Rechnung und Lieferschein als PDF, lückenlose Nummern, Storno als Gegenrechnung.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'rechnungen',
  version: '0.1.0',
  zweck: 'Rechnung und Lieferschein als PDF, lückenlose Nummern, Storno als Gegenrechnung.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* nummernPrefix (Default `RE-`), zahlungszielTage (Default 14), Firmenangaben */ }),
  rechte: ['rechnungen.lesen', 'rechnungen.erstellen', 'rechnungen.stornieren'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['rechnungen.erstellt'], hoert: ['bestellung.bezahlt', 'auftraege.abgeschlossen'] },
  daten: [
    { tabelle: 'rechnungen', personenbezug: 'name, adresse, email', zweck: 'Rechnungsstellung', aufbewahrung: 'gesetzlich: nicht löschen, nur sperren' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // PDF erzeugen und mailen (Queue)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/rechnungen (rechnungen.lesen)
- GET /api/rechnungen/:id/pdf
- POST /api/rechnungen/:id/storno (rechnungen.stornieren)

**Tabellen** (Schema `rechnungen`)
- rechnungen (unveränderlich, append-only)
- nummernkreise
- lieferscheine

**UI:** Admin: Rechnungsliste, PDF, Storno

**Config (zod):** nummernPrefix (Default `RE-`), zahlungszielTage (Default 14), Firmenangaben

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| rechnungen | name, adresse, email | Rechnungsstellung | gesetzlich: nicht löschen, nur sperren |

## Events

Sendet:
- `rechnungen.erstellt` → noch kein Hörer

Hört:
- `bestellung.bezahlt` ← `bestellung`
- `auftraege.abgeschlossen` ← `auftraege`

## Ports

- `rechnungen.offen_anlegen` (A4r, nachträglich): legt eine Rechnung an, die „offen“ ist, bis der Aufrufer die Zahlung bei sich verbucht (`rechnungen` kennt keinen Zahlungsstatus). Ein: wie `RechnungEingabe`, `quelle = "bestellung"` verboten (`PortFehler`). Aus: `{ id, nummer, nettoCent, steuerCent, bruttoCent, waehrung, datum, faellig, neu }`, `faellig = datum + zahlungszielTage`. Ruft `erstelleRechnung` in eigener tx (Nummer, Event `rechnungen.erstellt`, Mail mit PDF bei `empfaenger.email`); gleiche `quelle` + `quelleId` = dieselbe Rechnung, `neu: false`. Prüft keine Nutzerrechte.

## Jobs und Secrets

- Jobs: PDF erzeugen und mailen (Queue)
- Secrets: –

## Quelle heute

- `skeletons/s3-shop/backend/src/modules/core/shop/shop-invoice.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-invoice.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-invoice.processor.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-invoice-pdf.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-packing-slip-pdf.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-pdf-style.ts`

Snippets aus Reusable:
- [`lueckenlose-nummern-zaehlertabelle`](https://github.com/Saos-EBB/Reusable/tree/main/db/buchungen-nummern/lueckenlose-nummern-zaehlertabelle)
- [`pdf-erzeugen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/pdf-erzeugen)
- [`preis-rueckwaerts-gebuehr-und-mwst`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/zahlen-statistik/preis-rueckwaerts-gebuehr-und-mwst)
- [`append-only-tabelle-per-trigger`](https://github.com/Saos-EBB/Reusable/tree/main/db/trigger-constraints/append-only-tabelle-per-trigger)

## PR-Schritte

1. Manifest (config wie Nachr. 27) + Nummernkreis + append-only
2. Erzeugen aus Event `bestellung.bezahlt` (Snapshot im Event)
3. PDF-Job + Mail
4. Storno, Lieferschein, export/loeschen (= sperren)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- 100 parallele Rechnungen → Nummern ohne Lücke und ohne Doppel
- UPDATE/DELETE auf rechnungen schlägt fehl
- loeschen(personId) löscht nichts, markiert nur gesperrt

## Offen

- Pflichtangaben und E-Rechnung (Nachr. 21: „Rechnung rechtlich … noch nicht da“)
