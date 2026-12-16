# Modul `mail-eingang`

Gruppe: Arbeit und Automatisierung · Bauwelle 3 · Beleg: Nachr. 41 (#25), umbau-konzept „Mail (Herkunft: jobbot)“

Postfach per IMAP lesen, einstufen lassen, Antwort-Entwürfe, Freigabe vor Senden.

## Abhängigkeiten

- braucht: `automation`
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'mail-eingang',
  version: '0.1.0',
  zweck: 'Postfach per IMAP lesen, einstufen lassen, Antwort-Entwürfe, Freigabe vor Senden.',
  braucht: ['automation'],
  nutzt: [],
  config: z.object({ /* IMAP/SMTP, Kategorien, `auto_send` (Default false) */ }),
  rechte: ['mail-eingang.freigeben'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['mail-eingang.eingegangen', 'mail-eingang.entwurf_erstellt'], hoert: ['automation.aktion'] },
  daten: [
    { tabelle: 'received_mails', personenbezug: 'absender, betreff, text', zweck: 'Bearbeitung eingehender Mails', aufbewahrung: 'Frist aus config' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  secrets: ['IMAP_*', 'SMTP_*'],
  jobs: './jobs.ts', // IMAP abholen (Polling, Queue)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/mail-eingang (Posteingang)
- POST /api/mail-eingang/entwuerfe/:id/freigeben

**Tabellen** (Schema `mail_eingang`)
- received_mails
- outgoing_drafts

**UI:** Admin: Posteingang (Absender, Kategorie, eingegangen, Status), Freigabe

**Config (zod):** IMAP/SMTP, Kategorien, `auto_send` (Default false)

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| received_mails | absender, betreff, text | Bearbeitung eingehender Mails | Frist aus config |

## Events

Sendet:
- `mail-eingang.eingegangen` → `automation`
- `mail-eingang.entwurf_erstellt` → noch kein Hörer

Hört:
- `automation.aktion` ← `automation`

## Jobs und Secrets

- Jobs: IMAP abholen (Polling, Queue)
- Secrets: `IMAP_*`, `SMTP_*`

## Quelle heute

- neu (Vorlage: instantJobbot)

Snippets aus Reusable:
- [`imap-postfach-nur-lesend`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/imap-postfach-nur-lesend)
- [`gmail-senden-und-entwurf`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/gmail-senden-und-entwurf)
- [`doppelversand-sperre`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/doppelversand-sperre)
- [`dns-mx-pruefung`](https://github.com/Saos-EBB/Reusable/tree/main/backend/mail-dokumente/dns-mx-pruefung)

## PR-Schritte

1. Manifest + IMAP-Job (nur lesend)
2. Einstufen über automation
3. Entwürfe + Freigabe + Senden über Kernel-Mail

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Smoke nur mit Dry-Run (umbau-konzept: Tests haben echte Mails verschickt)
- `auto_send` Default false

## Offen

- Datenschutz: Kundenmails an LLM nur lokal (Nachr. 20)

## Wie gebaut (Stand N-mail-eingang)

Code: `module/mail-eingang`, Details in dessen `AGENTS.md`, Entwurf und Begründungen in [`docs/plan/status/N-mail-eingang.md`](../../plan/status/N-mail-eingang.md). Abweichungen von der Spec (die Codebase gilt):

- Kein eigenes SMTP und keine `SMTP_*`-Secrets: gesendet wird nur über die Kernel-Outbox (`ctx.mail`, Vorlage `antwort`, Doppelversand-Sperre `antwort-<Entwurf-ID>`). Die Antwort kommt von `KERNEL_MAIL_VON`, ohne `In-Reply-To`/`References`/`Reply-To`.
- Secrets mit festen Namen `MAIL_EINGANG_IMAP_USER`, `MAIL_EINGANG_IMAP_PASS` (statt `IMAP_*`); Host, Port, Ordner und TLS stehen in der Config.
- Keine eigene Kategorienliste in der Config: Kategorien legt `automation` fest.
- Eingestuft wird per Port `automation.ausloesen`, nicht über das Event `mail-eingang.eingegangen` (das trägt nur die ID und hat keinen Hörer).
- Zusätzlich: Recht `mail-eingang.lesen`, `GET /api/mail-eingang/:id`, `POST /api/mail-eingang/:id/kategorie` (Korrektur → `automation.korrigieren`), `DELETE /api/mail-eingang/:id`, Tabelle `postfach_stand`, Config `aufbewahrungTage` (`null`) und `proLauf` (50), Job `aufraeumen`.
- Nicht gebaut: IMAP IDLE (nur Polling alle 5 Minuten), HTML-zu-Text und Anhänge, mehrere Postfächer, Ordner verschieben oder als gelesen markieren, Entwurf verwerfen oder neu erzeugen, MX-Prüfung der Absender-Domain, Hörer für `mail-eingang.*`.
