# Modul `kontakt`

Gruppe: Seite und Inhalt · Bauwelle 1 · Beleg: Nachr. 41 (#7): „Kontakt und Anfragen sind ein Modul, weil die Tabellen fast gleich sind“

Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'kontakt',
  version: '0.1.0',
  zweck: 'Kontaktformular, Anfragen und Angebote (Anfrage → Angebot → angenommen/abgelehnt).',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Empfänger-Adresse, Aufbewahrungsfrist, Pflichtfelder */ }),
  rechte: ['kontakt.lesen', 'kontakt.beantworten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['kontakt.anfrage_eingegangen', 'kontakt.angebot_angenommen'], hoert: [] },
  daten: [
    { tabelle: 'anfragen', personenbezug: 'name, email, telefon, nachricht', zweck: 'Anfrage beantworten', aufbewahrung: 'Frist aus config (Vorschlag 12 Monate nach Abschluss)' },
    { tabelle: 'angebote', personenbezug: 'name, email, adresse', zweck: 'Angebot erstellen', aufbewahrung: 'Frist aus config' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // abgelaufene Anfragen löschen (täglich)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/kontakt (öffentlich, Altcha)
- GET /api/kontakt/anfragen (kontakt.lesen)
- POST /api/kontakt/anfragen/:id/angebot (kontakt.beantworten)

**Tabellen** (Schema `kontakt`)
- anfragen
- angebote

**UI:** Formular-Block, Admin: Anfragen-Liste mit Status

**Config (zod):** Empfänger-Adresse, Aufbewahrungsfrist, Pflichtfelder

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| anfragen | name, email, telefon, nachricht | Anfrage beantworten | Frist aus config (Vorschlag 12 Monate nach Abschluss) |
| angebote | name, email, adresse | Angebot erstellen | Frist aus config |

## Events

Sendet:
- `kontakt.anfrage_eingegangen` → `automation`
- `kontakt.angebot_angenommen` → noch kein Hörer

Hört:
–

## Jobs und Secrets

- Jobs: abgelaufene Anfragen löschen (täglich)
- Secrets: –

## Quelle heute

- `skeletons/s2-product/api/src/modules/contact.module.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-requests.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-intake.service.ts`

Snippets aus Reusable:
- [`oeffentliches-formular-absichern`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/oeffentliches-formular-absichern)
- [`altcha-proof-of-work-einmalig`](https://github.com/Saos-EBB/Reusable/tree/main/backend/lastschutz-robustheit/altcha-proof-of-work-einmalig)
- [`formular-csrf-trotz-samesite`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/formular-csrf-trotz-samesite)

## PR-Schritte

1. Manifest + Tabellen + POST mit Altcha und zod
2. Admin-Liste und Angebot
3. Löschjob + export/loeschen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Formular ohne Altcha → 400
- Löschjob entfernt nur abgelaufene
- export(personId) liefert Anfragen per E-Mail-Zuordnung

## Offen

- Frist der Aufbewahrung rechtlich klären
