# F01: Frontend: Vite und eigener Router

Beleg: umbau-konzept „Frontend“ (Next raus, Vite, eigener kleiner Router, React → später Preact) · wartet auf: `k01`, `k02`

Ein Frontend-Stack für alle Mandanten. Next fliegt raus (wird heute nur als Router + Build genutzt).

## Inhalt

- Vite + React, später Preact über `preact/compat`. Kein dritter Stack (kein Vanilla/Web-Components-Zweig).
- Eigener kleiner Router: Routen kommen aus den `ui.seiten` der aktiven Module, Navigation aus `ui.navigation`.
- Routen-Wächter (Login, Recht) aus den Rechten des Manifests.
- SEO-Seiten rendert das Backend (inhalte, katalog), das SPA übernimmt danach.
- fetch-Wrapper mit Cookie, CSRF, Fehlercodes. State: Signals statt zustand.
- Quelle: `skeletons/s2-product/web` (Vite), `skeletons/s3-shop/frontend`, `skeletons/s4-community/frontend` (Next).

## PR-Schritte

1. Router + Seiten aus Manifesten
2. Wächter + fetch-Wrapper
3. Navigation (oben/unten mobil)
4. Admin-Shell, in die Module ihre Admin-Seiten hängen

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Seite eines inaktiven Moduls ist nicht erreichbar
- Navigation nur mit Recht sichtbar

## Snippets aus Reusable

- [`spa-routen-waechter`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/api-auth/spa-routen-waechter)
- [`fetch-wrapper-cookie-csrf-fehlercodes`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/api-auth/fetch-wrapper-cookie-csrf-fehlercodes)
- [`navigation-eine-liste`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/navigation-scroll/navigation-eine-liste)
- [`topnav-bottomnav-mobil`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/navigation-scroll/topnav-bottomnav-mobil)
- [`einrichtungsseite-server-redirect`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/api-auth/einrichtungsseite-server-redirect)
