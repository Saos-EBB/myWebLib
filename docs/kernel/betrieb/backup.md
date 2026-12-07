# Betrieb: `backup`

Beleg: Nachr. 41 (#29), Nachr. 45 (restic)

Pull-Sicherung auf deinen PC, später Raspberry Pi; zweite Kopie außer Haus mit restic; Probe-Wiederherstellung.

Kein App-Modul, sondern Werkzeug außerhalb der App (Nachr. 41 „Betrieb“). Läuft unabhängig vom Kernel-Fortschritt.

## Schritte

1. pg_dump pro Mandant + Abholen per rrsync
2. restic außer Haus
3. monatliche Probe-Wiederherstellung mit Smoke-Test

## Abnahme

- Wiederherstellung startet und Smoke ist grün

## Snippets aus Reusable

- [`sicherung-abholen-rrsync`](https://github.com/Saos-EBB/Reusable/tree/main/devops/backup/sicherung-abholen-rrsync)
- [`zweite-kopie-ausser-haus-restic`](https://github.com/Saos-EBB/Reusable/tree/main/devops/backup/zweite-kopie-ausser-haus-restic)
- [`probe-wiederherstellung-docker`](https://github.com/Saos-EBB/Reusable/tree/main/devops/backup/probe-wiederherstellung-docker)
