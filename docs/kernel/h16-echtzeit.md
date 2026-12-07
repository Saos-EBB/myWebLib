# H16 Kernel-Echtzeit (WebSocket)

**Ziel:** Ein gemeinsamer Echtzeit-Dienst im Kernel, statt dass jedes Modul ein eigenes Gateway mitbringt. Heute gibt es drei: `skeletons/s3-shop/backend/src/modules/shop-alerts/shop-alerts.gateway.ts`, `skeletons/s4-community/backend/src/modules/core/chat/chat.gateway.ts`, `.../hidden/beef/beef.gateway.ts`, dazu `backend/src/common/realtime/redis-io.adapter.ts`.

**Wartet auf:** H01. **Blockiert:** H09 PR 6 (Alerts), H12 PR 4 (Chat), H13 (beef). **Thread:** Kernel (nach H15).

## Vertrag
- Socket.io bleibt (die Next-Frontends von S3 und S4 sprechen es).
- `ctx.realtime.on(event, handler)`, `ctx.realtime.toUser(userId, event, data)`, `ctx.realtime.toRoom(room, …)`. Event-Namen bekommen den Modulnamen als Präfix, außer die Frontends erwarten heute andere Namen (dann Alias-Tabelle im Modul).
- Login am Socket über den Principal aus auth (H04), Rate-Limit pro Verbindung, Redis-Adapter nur wenn `REDIS_URL` gesetzt.
- Vorbild yb-java `kernel/.../ws/` (Räume, Limits, 1012 beim Shutdown).

## PRs
1. Dienst, Auth-Handshake, Räume, Tests mit socket.io-client. 2. Redis-Adapter, Shutdown sauber.
