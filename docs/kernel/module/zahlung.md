# Modul `zahlung`

Gruppe: Verkaufen · Bauwelle 1 · Beleg: Nachr. 41 (#10)

Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: `bestellung`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'zahlung',
  version: '0.1.0',
  zweck: 'Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Anbieter `stripe` | `fake`, Währung */ }),
  rechte: ['zahlung.erstatten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['zahlung.eingegangen', 'zahlung.fehlgeschlagen', 'zahlung.erstattet', 'zahlung.abo_geaendert'], hoert: ['reklamation.erstattung_angefordert'] },
  daten: [
    { tabelle: 'zahlungen', personenbezug: 'stripe_kunden_id, email', zweck: 'Zahlungsabwicklung', aufbewahrung: 'gesetzlich' },
    { tabelle: 'abos', personenbezug: 'user_id', zweck: 'Abo-Verwaltung', aufbewahrung: 'bis Vertragsende + gesetzlich' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  secrets: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  jobs: './jobs.ts', // externe Erstattungen abgleichen (täglich)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/zahlung/webhook (Stripe-Signatur)
- POST /api/zahlung/:id/erstatten (zahlung.erstatten)

**Tabellen** (Schema `zahlung`)
- zahlungen
- webhook_ereignisse (Duplikat-Sperre)
- abos

**UI:** Admin: Zahlungen, Erstattung

**Config (zod):** Anbieter `stripe` | `fake`, Währung

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| zahlungen | stripe_kunden_id, email | Zahlungsabwicklung | gesetzlich |
| abos | user_id | Abo-Verwaltung | bis Vertragsende + gesetzlich |

## Events

Sendet:
- `zahlung.eingegangen` → `bestellung`, `guthaben`
- `zahlung.fehlgeschlagen` → noch kein Hörer
- `zahlung.erstattet` → `bestellung`, `reklamation`
- `zahlung.abo_geaendert` → noch kein Hörer

Hört:
- `reklamation.erstattung_angefordert` ← `reklamation`

## Jobs und Secrets

- Jobs: externe Erstattungen abgleichen (täglich)
- Secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`

## Quelle heute

- `skeletons/s2-product/api/src/payment.controller.ts`
- `skeletons/s3-shop/backend/src/modules/core/payment`
- `skeletons/s4-community/backend/src/modules/core/payment (ohne Coins)`
- `packages/payment`

Snippets aus Reusable:
- [`stripe-checkout-bezahlt-und-abo`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/stripe-checkout-bezahlt-und-abo)
- [`stripe-webhook-neutrale-events`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/stripe-webhook-neutrale-events)
- [`webhook-handler-duplikat-und-reihenfolge-tolerant`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/webhook-handler-duplikat-und-reihenfolge-tolerant)
- [`idempotency-keys-fuer-zahlungsaufrufe`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/idempotency-keys-fuer-zahlungsaufrufe)
- [`externe-erstattungen-abgleichen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/externe-erstattungen-abgleichen)
- [`fake-payment-gateway-lokal`](https://github.com/Saos-EBB/Reusable/tree/main/testing/test-doubles/fake-payment-gateway-lokal)

## PR-Schritte

1. Manifest + Port `zahlung.starten(betrag, referenz)` + Fake-Anbieter
2. Stripe + Webhook (Duplikat- und Reihenfolge-tolerant)
3. Abos + Erstattung
4. packages/payment hier aufgehen lassen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Gleicher Webhook zweimal = ein Event
- Webhook ohne gültige Signatur → 400
- Fake-Anbieter nur wenn NODE_ENV≠production

## Offen

–
