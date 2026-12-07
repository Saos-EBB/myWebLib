# Modul `web-kit`

Gruppe: Seite und Inhalt · Bauwelle 1 · Beleg: Nachr. 41 (#30)

Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'web-kit',
  version: '0.1.0',
  zweck: 'Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* welche Bausteine aktiv sind, Motion aus bei prefers-reduced-motion */ }),
  rechte: [],
  routen: [],
  migrationen: [],
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: [], hoert: [] },
  daten: 'keine',
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
`routen: []`

**Tabellen** (Schema `web_kit`)
`migrationen: []`

**UI:** nur Bausteine, keine eigenen Seiten

**Config (zod):** welche Bausteine aktiv sind, Motion aus bei prefers-reduced-motion

## Personendaten

`keine`

## Events

Sendet:
–

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `webLab/web-kit/src`
- `webLab/face-dots`

Snippets aus Reusable:
- [`theme-ohne-flackern`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/theme-ohne-flackern)

## PR-Schritte

1. Manifest mit `routen: []`, `migrationen: []`, `daten: "keine"`
2. webLab/web-kit als Modul-UI einhängen, Consent schreibt über die Kernel-DSGVO-API (k06), nicht selbst

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Modul lädt mit leeren Routen und `daten: "keine"`
- Consent-Entscheidung landet im Kernel-Einwilligungs-Log

## Offen

–
