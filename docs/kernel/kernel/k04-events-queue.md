# K04: Events, Ports, Queue und Cron

Beleg: Nachr. 19 (Kernel: Queue, Events), Nachr. 39 (jobs-Feld), Nachr. 45 (pg-boss) · wartet auf: `k02`

Events zwischen Modulen, Jobs und Cron in Postgres mit pg-boss. Kein Redis.

## Inhalt

- Events: typisiert, Name `<modul>.<ereignis>`, Payload als zod-Schema im Manifest. Zustellung nach Commit (Outbox in `kernel`), Hörer idempotent.
- Ports: synchrone Aufrufe zwischen Modulen ohne Import (z. B. `katalog.preis`). Vorschlag, siehe manifest.md.
- Queue: pg-boss im Schema `kernel_queue`, Job-Namen `<modul>.<job>`. `singletonKey` nur mit passender `policy` (Fallstrick aus Reusable #42).
- Cron in Zeitzone des Mandanten (Default Europe/Vienna).
- Stoppbare Läufe (AbortController) beim Shutdown.

## PR-Schritte

1. Event-Bus mit Outbox + Typen
2. pg-boss einbinden, `ctx.jobs`
3. Cron aus Manifest `jobs`
4. Ports

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Event wird erst nach Commit zugestellt
- Doppelter Job mit singletonKey → ein Lauf
- Absturz vor Commit → Retry, Ergebnis genau einmal

## Snippets aus Reusable

- [`queue-und-cron-in-postgres-pg-boss`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/queue-und-cron-in-postgres-pg-boss)
- [`typisierter-event-bus-zwischen-modulen`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/stile/typisierter-event-bus-zwischen-modulen)
- [`idempotenter-queue-job`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/idempotenter-queue-job)
- [`stoppbarer-lauf-mit-abortcontroller`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/stoppbarer-lauf-mit-abortcontroller)
- [`job-runner-registry-advisory-lock`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/job-runner-registry-advisory-lock)
- [`aufraeumen-ohne-scheduler`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/aufraeumen-ohne-scheduler)
