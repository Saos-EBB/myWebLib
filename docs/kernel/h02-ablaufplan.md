# H02 Ablaufplan beim Laden

**Ziel (Idee von Saos):** Der Kernel erzeugt beim Start einen Plan der **geladenen** Module mit Erklärung, was welches Modul macht, wie sie zusammenhängen und in welcher Reihenfolge sie starten. Andere Modulliste, anderer Plan.

**Wartet auf:** H01. **Thread:** Kernel.

## PR 1: Plan sammeln
- `buildPlan()` nach dem Start: `SystemPlan { client, modules: [{name, describe, order, reason}], edges: [{from, to, kind: "requires"|"uses"}], routes: [{module, method, path}], jobs, events: [{type, emitters, subscribers}], ports: [{port, provider, users}] }`.
- `reason`: „requires: legal“ bzw. „uses: security (aktiv)“ bzw. „keine Abhängigkeit“.
- Routen aus Nests `DiscoveryService`/Router-Explorer je Modul. Events und Ports aus den Registrierungen in `ModuleContext`.
- Leeres `describe` = Startfehler (Pflichtfeld).
- Tests: zwei Modullisten, zwei Pläne; inaktive Module tauchen nicht auf; Reihenfolge = Loader.

## PR 2: Ausgabe
- Beim Start `data/system-plan.md`: Mermaid `flowchart BT` (requires durchgezogen, uses gestrichelt), danach Tabellen Startreihenfolge mit Erklärung, Routen, Events, Ports, Jobs.
- `GET <prefix>/admin/system` als JSON, nur für Owner/Admin (Guard aus H04, bis dahin nur mit `KERNEL_DEV=1`).
- CLI: `mylib plan <slug>` druckt den Plan ohne DB (nur Loader + Metadaten).
- Tests: Datei entsteht, JSON gleich Datei-Inhalt, ohne Recht 403.

## Nicht bauen
Live-Ansicht, Laufzeit-Metriken, Aufrufe innerhalb eines Moduls.
