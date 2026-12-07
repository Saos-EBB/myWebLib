# Betrieb: `monitoring`

Beleg: Nachr. 41 (#30), Nachr. 43, Nachr. 45 (Gatus, ntfy, Uptime Kuma)

Uptime, Statusseite, Alarm aufs Handy, Rollback-Alarm, Missbrauchsmeldung ohne Inhalt.

Kein App-Modul, sondern Werkzeug außerhalb der App (Nachr. 41 „Betrieb“). Läuft unabhängig vom Kernel-Fortschritt.

## Schritte

1. ✓ Gatus-Config aus allen Mandanten erzeugen (#54, `packages/betrieb/src/gatus.ts`)
2. ✓ ntfy für Alarme (#55, `compose/waechter.yml`)
3. ✓ Rollbacks melden nur Mandant/Art/Zeit (#55, #56). Offen: `llm.missbrauch_verdacht` → `melde()` aus `packages/betrieb/src/alarm.ts` anbinden, sobald das Modul `llm` existiert (Events stehen seit k04)

## Abnahme

- Meldung enthält keinen Inhalt

## Snippets aus Reusable

- [`statusseite-gatus-aus-mandantenliste`](https://github.com/Saos-EBB/Reusable/tree/main/devops/betrieb-monitoring/statusseite-gatus-aus-mandantenliste)
- [`alarm-aufs-handy-ntfy`](https://github.com/Saos-EBB/Reusable/tree/main/devops/betrieb-monitoring/alarm-aufs-handy-ntfy)
- [`uptime-monitoring-uptime-kuma`](https://github.com/Saos-EBB/Reusable/tree/main/devops/betrieb-monitoring/uptime-monitoring-uptime-kuma)
