# Modul `llm`

Gruppe: Arbeit und Automatisierung · Bauwelle 1 · Beleg: Nachr. 19 („llm: gemeinsamer Dienst“), Nachr. 20 („es läuft pro mandant“), Nachr. 7/9 (Modelle und Lizenzen)

Gemeinsamer Dienst für alle Module: lokaler Modellserver pro Mandant, Modell-Schalter, Klassifizierer.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: `automation`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'llm',
  version: '0.1.0',
  zweck: 'Gemeinsamer Dienst für alle Module: lokaler Modellserver pro Mandant, Modell-Schalter, Klassifizierer.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Server-URL (OpenAI-kompatibel), Modell Einstufen (Nimble 9B / Tev1), Modell Erzeugen (Gemma 4 / Qwen3), maxModelle = 1 */ }),
  rechte: ['llm.einstellen'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['llm.missbrauch_verdacht'], hoert: [] },
  daten: [
    { tabelle: 'urteile_cache', personenbezug: 'Text-Hash, kein Klartext', zweck: 'Wiederholte Einstufung sparen', aufbewahrung: 'Vorschlag 30 Tage' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- keine öffentlichen; Port `llm.einstufen(text, labels)`, `llm.erzeugen(prompt)`

**Tabellen** (Schema `llm`)
- urteile_cache
- aufrufe (nur Metadaten)

**UI:** Admin: Modelle, Status

**Config (zod):** Server-URL (OpenAI-kompatibel), Modell Einstufen (Nimble 9B / Tev1), Modell Erzeugen (Gemma 4 / Qwen3), maxModelle = 1

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| urteile_cache | Text-Hash, kein Klartext | Wiederholte Einstufung sparen | Vorschlag 30 Tage |

## Events

Sendet:
- `llm.missbrauch_verdacht` → noch kein Hörer

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- neu (Vorlage: instantJobbot und Reusable llm/)

Snippets aus Reusable:
- [`llm-provider-interface-registry`](https://github.com/Saos-EBB/Reusable/tree/main/llm/provider/llm-provider-interface-registry)
- [`openai-kompatibler-sse-client`](https://github.com/Saos-EBB/Reusable/tree/main/llm/provider/openai-kompatibler-sse-client)
- [`exklusiver-modell-schalter`](https://github.com/Saos-EBB/Reusable/tree/main/llm/lokaler-betrieb/exklusiver-modell-schalter)
- [`ram-rueckfrage-vor-modellstart`](https://github.com/Saos-EBB/Reusable/tree/main/llm/lokaler-betrieb/ram-rueckfrage-vor-modellstart)
- [`ein-buchstaben-klassifizierer-mit-prefix-priming`](https://github.com/Saos-EBB/Reusable/tree/main/llm/klassifizierung/ein-buchstaben-klassifizierer-mit-prefix-priming)
- [`klassifizierer-urteile-cachen`](https://github.com/Saos-EBB/Reusable/tree/main/llm/klassifizierung/klassifizierer-urteile-cachen)

## PR-Schritte

1. Manifest + Provider-Schnittstelle + Fake-Provider
2. Einstufen (Ein-Buchstaben) + Cache
3. Erzeugen (SSE)
4. Missbrauchs-Erkennung zuerst per Regeln (Nachr. 19)

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Nur Modelle aus der Lizenz-Liste (MIT/Apache) erlaubt
- Missbrauchsmeldung enthält keinen Inhalt, nur Mandant/Art/Zeit (Nachr. 19)

## Offen

- Wo läuft der Modellserver: im Mandanten-Stack zu viel RAM (umbau-konzept), also eigener Host pro Mandant?
