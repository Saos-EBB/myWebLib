# @mylib/modul-llm

Gemeinsamer Dienst für Sprachmodelle. Handoff: `docs/kernel/module/llm.md`.

Stand: Schritt 1 (Anbieter-Schnittstelle, Fake-Anbieter, Lizenz-Liste, Aufruf-Protokoll, Status), Schritt 2 (Einstufen + Urteils-Cache). Offen: Erzeugen per SSE (Schritt 3), Missbrauchs-Regeln + Event `llm.missbrauch_verdacht` (Schritt 4), echter Anbieter (OpenAI-kompatibel), Admin-UI.

- **Host ist offen:** kein Server, keine URL im Code oder in der Config. Ein echter Anbieter implementiert `Anbieter` (`src/anbieter.ts`: `modelle()`, `erzeugen()`) und kommt als neue `art` in die Config, wenn Saos den Host entschieden hat.
- Config: `anbieter` (heute nur `{ art: "fake", antworten? }`), `modelle { einstufen, erzeugen }` (Standard `fake`), `timeoutMs` (60 s).
- Lizenz-Liste `ERLAUBTE_MODELLE` (`src/index.ts`): nur MIT/Apache-2.0, je Eintrag ein Beleg zum genauen Modell. Ein Modell außerhalb der Liste → Kernel startet nicht. Heute steht nur `fake` drin. Kandidaten (vor dem Eintragen den genauen Modellnamen des Servers und die Lizenz der Variante prüfen): Gemma 4 laut Google unter Apache 2.0 (opensource.googleblog.com, März 2026); Qwen3 laut Qwen-Blog Apache 2.0, aber nicht jede spätere Variante (z. B. Qwen3.8 Max mit Einschränkungen).
- `rufe(ctx, zweck, { nachrichten })`: Timeout, Fehlerbremse aus k13 (nach 5 Fehlern in Folge 503 ohne Serveranfrage, 30 s Pause), Protokoll in `llm.aufrufe` nur mit Zweck, Modell, Dauer, Tokens, ok. Nie Prompt, Antwort oder Nutzer-ID; Cron `aufraeumen` löscht nach 90 Tagen. 
- `einstufen(ctx, text, labels)` (`src/einstufen.ts`): 2–26 Kategorien als A), B), …; letzte Nachricht `assistent: "Kategorie:"` (Prefix-Priming), `maxTokens` 1, Temperatur 0; erster Buchstabe → Label, sonst `EinstufFehler` (nicht gecacht). Cache `llm.urteile_cache`: Schlüssel = SHA-256 aus Modell, Kategorien (Reihenfolge zählt) und Text, nie Klartext, 30 Tage. Im Verarbeitungsverzeichnis geführt; `export`/`loeschen` leer, weil keine Nutzer-ID drinsteht.
- Ports (`ctx.ports.llm.*`, für Module mit `braucht`/`nutzt: ["llm"]`, ohne Rechteprüfung): `einstufen { text, labels } → { label, ausCache }` (ruft `einstufen`, `EinstufFehler` und Bremse kommen durch) und `erzeugen { nachrichten, maxTokens? } → { text }` (ruft `rufe(ctx, "erzeugen", …)`, ohne SSE). Genutzt von `automation`.
- `GET /api/llm/status` (Recht `llm.einstellen`): Anbieter, erreichbar, Bremse, Modelle mit Lizenz und ob geladen, Aufrufe der letzten 24 h.
- smoke: rot, wenn der Server nicht antwortet oder ein konfiguriertes Modell nicht geladen ist.
- Tests: `npm test -w module/llm`, DB-Teil mit `KERNEL_TEST_PG` (DB `llm_test`, Rolle `llm`).
