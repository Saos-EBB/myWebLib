# K07: Audit-Log

Beleg: Nachr. 41 (Kernel: Audit-Log, aus #21) · wartet auf: `k02`

Append-only Log für Admin-Eingriffe und sicherheitsrelevante Ereignisse.

## Inhalt

- Tabelle `kernel.audit` per Trigger append-only.
- `ctx.audit.log(aktion, ziel, details)` für Module.
- Admin-Eingriffe (Nutzer sperren, Rolle ändern, Übernahme) immer mit Grund.

## PR-Schritte

1. Tabelle + Trigger + API
2. Admin-Ansicht mit Filter

## Stand

Fertig. Schritt 1 #97: `db/kernel/004.sql`, `ctx.audit.log(c, …)`, Konto-Admin schreibt mit Grund. Details in `packages/kernel/AGENTS.md`. Abweichung: `log` nimmt die tx `c` als ersten Parameter (wie `ctx.events.senden`) und `grund` als eigene Spalte. Schritt 2 im PR „Audit-Log Schritt 2“: `GET /api/kernel/audit` mit Filtern (`src/audit.ts`). Seite `/admin/kernel/audit` kam mit k09 Schritt 2.

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- UPDATE/DELETE auf audit schlägt fehl

## Snippets aus Reusable

- [`append-only-tabelle-per-trigger`](https://github.com/Saos-EBB/Reusable/tree/main/db/trigger-constraints/append-only-tabelle-per-trigger)
- [`admin-eingriffe-audit-und-uebernahmeschutz`](https://github.com/Saos-EBB/Reusable/tree/main/backend/auth/admin-eingriffe-audit-und-uebernahmeschutz)
