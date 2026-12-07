# K08: Echtzeit per SSE

Beleg: Nachr. 39 Punkt 5 (SSE in den Kernel), umbau-konzept (socket.io nur Chat) · wartet auf: `k01`, `k05`

Ein SSE-Kanal pro Sitzung. Module senden über `ctx.echtzeit.an(userId | rolle, event, daten)`.

## Inhalt

- Ersetzt S3 `shop-alerts.gateway.ts` und die Ban/Notification-Auslieferung aus S4 `ChatGateway`.
- Kein Redis-Adapter: ein Prozess pro Mandant.
- Heartbeat, Reconnect mit `Last-Event-ID`.

## PR-Schritte

1. SSE-Endpoint + Auth
2. ctx.echtzeit
3. Admin-Live-Alerts aus S3 umziehen

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Nur eigener Nutzer bekommt seine Events
- Verbindung wird beim Shutdown sauber beendet

## Snippets aus Reusable

- [`sse-kanal-im-node-http-server`](https://github.com/Saos-EBB/Reusable/tree/main/backend/echtzeit/sse-kanal-im-node-http-server)
