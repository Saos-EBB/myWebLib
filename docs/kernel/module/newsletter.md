# Modul `newsletter`

Gruppe: Seite und Inhalt · Bauwelle 1 · Beleg: Nachr. 41 (#12)

Newsletter mit Double Opt-in, Abmelden mit einem Klick.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'newsletter',
  version: '0.1.0',
  zweck: 'Newsletter mit Double Opt-in, Abmelden mit einem Klick.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Absender, Stapelgröße */ }),
  rechte: ['newsletter.senden'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['newsletter.angemeldet'], hoert: [] },
  daten: [
    { tabelle: 'abonnenten', personenbezug: 'email, bestaetigt_am, ip_hash', zweck: 'Newsletter-Versand', aufbewahrung: 'bis Abmeldung, danach sofort löschen' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // Versand einer Ausgabe in Stapeln (Queue)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/newsletter/anmelden (öffentlich)
- GET /api/newsletter/bestaetigen/:token
- POST /api/newsletter/abmelden (RFC 8058)
- POST /api/newsletter/ausgaben (newsletter.senden)

**Tabellen** (Schema `newsletter`)
- abonnenten
- ausgaben

**UI:** Anmelde-Block, Admin: Abonnenten, Ausgabe schreiben

**Config (zod):** Absender, Stapelgröße

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| abonnenten | email, bestaetigt_am, ip_hash | Newsletter-Versand | bis Abmeldung, danach sofort löschen |

## Events

Sendet:
- `newsletter.angemeldet` → noch kein Hörer

Hört:
–

## Jobs und Secrets

- Jobs: Versand einer Ausgabe in Stapeln (Queue)
- Secrets: –

## Quelle heute

- `skeletons/s2-product/api/src/modules/newsletter.module.ts`
- `skeletons/s2-product/web/src/newsletter.ts`

Snippets aus Reusable:
- [`abmelden-mit-einem-klick-rfc8058`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/abmelden-mit-einem-klick-rfc8058)
- [`mail-outbox-skip-locked`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/mail-outbox-skip-locked)
- [`doppelversand-sperre`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/doppelversand-sperre)

## PR-Schritte

1. Opt-in + Bestätigung + Abmelden
2. Versand-Job über Kernel-Mail (k10)
3. export/loeschen + smoke

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Unbestätigte Adresse bekommt keine Ausgabe
- List-Unsubscribe-Post-Header gesetzt
- Doppelter Versand-Job sendet nicht doppelt

## Offen

–
