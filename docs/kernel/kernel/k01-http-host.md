# K01: HTTP-Host auf node:http

Beleg: Nachr. 21 (Nest oder eigener Kern), Nachr. 22–23 (plain node:http, drei Regeln) · wartet auf: `k00`

Ein schlanker HTTP-Kern ohne Framework, hinter Caddy. Node spricht nur HTTP/1.1 intern, Caddy macht TLS und HTTP/2.

## Inhalt

- `node:http` Server, lauscht nur intern. Caddy davor (TLS, HTTP/2, CSP-Header).
- Router: nur exakte Pfade und einfache `:id`-Segmente, keine Regex aus Routen-Strings (Nachr. 23).
- Jede Route deklariert: Methode, Pfad, Recht (oder `oeffentlich: true`), zod-Schema für Query/Body/Antwort.
- Kein `req.headersDistinct`. JSON nur über zod.
- Limits: Body-Größe, Header-Größe, `headersTimeout`, `requestTimeout`, `keepAliveTimeout`.
- Einheitliches Fehlerformat (`zentrale-fehlercodes`), CSRF für Cookie-Sessions, Security-Header.
- Graceful Shutdown: keine neuen Verbindungen, laufende fertig, Queue stoppen, Pool schließen.
- Kontext pro Anfrage: `user`, `rechte`, `requestId`, `log`.

## PR-Schritte

1. Server + Router + Fehlerformat + Limits
2. zod an der Grenze + CSRF + Header
3. Graceful Shutdown
4. Strukturtests: jede Route braucht Login oder `oeffentlich`, Beschuss mit zu großem Body und kaputtem JSON

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Route mit Regex-Pfad wird beim Registrieren abgelehnt
- Body über Limit → 413
- kaputtes JSON → 400 im Fehlerformat
- Header `__proto__` stürzt nicht ab

## Snippets aus Reusable

- [`node-http-server-ohne-framework`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/node-http-server-ohne-framework)
- [`zentrale-fehlercodes`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/zentrale-fehlercodes)
- [`graceful-shutdown-keepalive`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/graceful-shutdown-keepalive)
- [`query-schema-pruefung-an-der-grenze`](https://github.com/Saos-EBB/Reusable/tree/main/backend/konfiguration/query-schema-pruefung-an-der-grenze)
- [`formular-csrf-trotz-samesite`](https://github.com/Saos-EBB/Reusable/tree/main/backend/http-server/formular-csrf-trotz-samesite)
- [`csp-und-sicherheits-header`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/build-auslieferung/csp-und-sicherheits-header)
- [`test-jede-route-braucht-login`](https://github.com/Saos-EBB/Reusable/tree/main/testing/strukturtests/test-jede-route-braucht-login)
