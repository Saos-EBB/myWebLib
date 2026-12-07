# K03: Ablaufplan beim Laden

Beleg: Idee von Saos im Thread „Kernel-Umbau“ (07.12.) · wartet auf: `k02`

Beim Start erzeugt der Kernel aus den geladenen Manifesten einen Ablaufplan: welche Module in welcher Reihenfolge starten und warum, was jedes macht, welche Events zwischen ihnen fließen, welche Jobs laufen, welche Personendaten wo liegen. Der Plan passt sich an die geladenen Module an.

## Inhalt

- Eingabe: Ergebnis des Loaders (Reihenfolge + `after`) und die Manifeste.
- Ausgabe 1: Markdown (`ablaufplan.md`) im Log-Verzeichnis und unter `GET /api/kernel/ablaufplan` (Recht `kernel.admin`).
- Ausgabe 2: Mermaid-Graph (Abhängigkeiten durchgezogen, Events gestrichelt).
- Abschnitte: Startreihenfolge mit Grund, je Modul Zweck/Routen/Rechte/Jobs, Event-Fluss (wer sendet, wer hört, Events ohne Hörer markiert), Verarbeitungsverzeichnis-Auszug.
- Beispiele, wie das aussieht: [beispiele.md](../beispiele.md), dort ist der Plan für vier Mandanten schon erzeugt.

## PR-Schritte

1. Plan-Modell aus Loader + Manifesten
2. Markdown + Mermaid
3. Route + Datei beim Start
4. Admin-Seite im Frontend

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Plan ändert sich, wenn ein Modul in tenant.json fehlt
- Event ohne Hörer wird markiert
- Snapshot-Test für ein festes Beispiel

## Snippets aus Reusable

–
