# @mylib/web

Frontend-Stack für alle Mandanten: Vite + React (später Preact über `preact/compat`), eigener kleiner Router, State über Signals (`@preact/signals-core`). Plan: `docs/kernel/frontend/f01-vite-router.md`.

Stand: f01 Schritt 1 (Router + Seiten aus Manifesten).

## Seiten aus Manifesten (`src/seiten.ts`)
- Ein Modul mit `ui.seiten` im Manifest legt `<modul>/ui/seiten.tsx` an: `export const seiten: SeiteDef[] = [{ pfad, ansicht }]`.
- Die App kennt alle Seiten-Dateien über `quellenAusGlob(import.meta.glob("…/module/*/ui/seiten.tsx"))` (eigener Chunk je Modul). Welche aktiv sind, sagt der Kernel: `GET /api/kernel/ui` (`packages/kernel/src/ui.ts`).
- `ladeSeiten({ module, quellen, eigene })` lädt nur die Dateien aktiver Module. Regeln wie im Kernel: Seiten eines Moduls liegen unter `/<modul>`, Pfade nur `a-z0-9._-` und `:name`, kein Pfad doppelt. Fehler werden gesammelt, die übrigen Seiten laufen. `eigene` = Seiten der App ohne Modul (z. B. `/`).

## Router (`src/router.ts`, `src/react.tsx`)
- `new SpaRouter(seiten, window)`, `router.start()` hört auf Zurück/Vor. `ort` und `treffer` sind Signals.
- Feste Segmente gewinnen gegen Parameter; Parameter kommen dekodiert.
- `navigiere(ziel)`: passt eine SPA-Seite → `pushState`, sonst normale Navigation. So übernehmen vom Backend gerenderte SEO-Seiten (inhalte, katalog) ohne Sonderfall.
- React: `<RouterProvider>`, `<Ansicht nichtGefunden>`, `<Link href>` (echtes `href`, Modifier-Tasten/`target` bleiben beim Browser), `useWert(signal)`.

## Demo und E2E (`demo/`)
- `demo/server.ts`: Kernel mit `blog` (aktiv) und `shop` (inaktiv). `demo/main.tsx`: App wie oben.
- `npm run build -w packages/web && npm run demo:build -w packages/web && npm run e2e -w packages/web`: echter Kernel + `vite preview` + Chromium. Braucht ein installiertes `playwright` (keine Paket-Abhängigkeit).

## Tests
`npm test -w packages/web` (Node 26, nach `build`). React wird mit `react-dom/server` geprüft, kein DOM nötig.

## Noch nicht
Wächter + fetch-Wrapper (Schritt 2), Navigation oben/unten mobil (3), Admin-Shell (4).
