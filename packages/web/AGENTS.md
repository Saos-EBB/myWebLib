# @mylib/web

Frontend-Stack für alle Mandanten: Vite + React (später Preact über `preact/compat`), eigener kleiner Router, State über Signals (`@preact/signals-core`). Plan: `docs/kernel/frontend/f01-vite-router.md`.

Stand: f01 fertig (Router + Seiten aus Manifesten, Wächter + fetch-Wrapper, Navigation, Admin-Shell). Nächster Handoff: `docs/kernel/frontend/f02-baukasten.md`.

## Seiten aus Manifesten (`src/seiten.ts`)
- Ein Modul mit `ui.seiten` im Manifest legt `<modul>/ui/seiten.tsx` an: `export const seiten: SeiteDef[] = [{ pfad, ansicht }]`.
- Die App kennt alle Seiten-Dateien über `quellenAusGlob(import.meta.glob("…/module/*/ui/seiten.tsx"))` (eigener Chunk je Modul). Welche aktiv sind, sagt der Kernel: `GET /api/kernel/ui` (`packages/kernel/src/ui.ts`).
- `ladeSeiten({ module, quellen, eigene })` lädt nur die Dateien aktiver Module. Regeln wie im Kernel: Seiten eines Moduls liegen unter `/<modul>`, Pfade nur `a-z0-9._-` und `:name`, kein Pfad doppelt. Fehler werden gesammelt, die übrigen Seiten laufen. `eigene` = Seiten der App ohne Modul (z. B. `/`).

## Router (`src/router.ts`, `src/react.tsx`)
- `new SpaRouter(seiten, window)`, `router.start()` hört auf Zurück/Vor. `ort` und `treffer` sind Signals.
- Feste Segmente gewinnen gegen Parameter; Parameter kommen dekodiert.
- `navigiere(ziel)`: passt eine SPA-Seite → `pushState`, sonst normale Navigation. So übernehmen vom Backend gerenderte SEO-Seiten (inhalte, katalog) ohne Sonderfall.
- React: `<RouterProvider>`, `<Ansicht nichtGefunden>`, `<Link href>` (echtes `href`, Modifier-Tasten/`target` bleiben beim Browser), `useWert(signal)`.

## Wächter (`src/router.ts`)
- Jede Seite hat genau eins von `recht` (nur `<modul>.<aktion>` des eigenen Moduls), `angemeldet: true`, `oeffentlich: true`. Sonst lädt sie nicht.
- `router.zugang` (Signal, `{ angemeldet, rechte }` aus `GET /api/kernel/ui`) → `router.status`: `seite`, `nicht-gefunden`, `verboten` (angemeldet, Recht fehlt), `anmelden` (Gast; `<Ansicht>` leitet zu `anmeldePfad?zurueck=…` weiter, Standard `/konto/anmelden`).
- Nach der Anmeldung nur `sichererZurueck(zurueck)` verwenden (keine offene Weiterleitung).
- Nur Anzeige. Geschützt sind die Daten durch die Rechte an den API-Routen.

## fetch-Wrapper (`src/api.ts`)
- `erstelleApi({ beiNichtAngemeldet })` → `api(pfad, { methode?, body?, query?, signal? })`. Nur Pfade unter `/api/`, Cookie nur same-origin, JSON rein/raus, 204 → `undefined`.
- Fehler als `ApiFehler { code, status, details, requestId }` mit den Codes aus `packages/kernel/src/http/fehler.ts`, plus `netz` und `antwort_kaputt`. 401 ruft `beiNichtAngemeldet`.
- CSRF: kein Token. Der Kernel prüft `Sec-Fetch-Site`/`Origin` (k01), der Browser setzt beide selbst.
- `ladeUi(api)` holt `/api/kernel/ui`.

## Navigation (`src/navigation.tsx`, `css/navigation.css`)
- `<Navigation eintraege={[…, ...ui.navigation]} />`: eine Liste für beide Größen. Oben (sticky), bis 600px (`--bp-narrow`) Leiste unten mit Safe-Area. CSS einbinden: `import "@mylib/web/css/navigation.css"`.
- Einträge kommen schon nach Recht gefiltert vom Kernel. Aktiver Eintrag (genau oder längster Präfix, `/` nur genau) bekommt `aria-current="page"`.
- CSS nur mit Tokens aus `webLab/design/tokens.css`; ein Test lehnt feste Farbwerte ab.

## Admin-Shell (`src/admin.tsx`, `css/admin.css`)
- Kein Admin-Modul: ein Modul mit `ui.admin` legt `<modul>/ui/admin.tsx` an: `export const admin: AdminSeiteDef[] = [{ pfad, titel, recht, ansicht }]`. Pfad unter `/admin/<modul>`, Recht Pflicht und aus dem eigenen Modul.
- App: `ladeSeiten({ …, adminQuellen: quellenAusGlob<AdminQuelle>(import.meta.glob("…/module/*/ui/admin.tsx"), "admin"), festeAdmin: { kernel: kernelAdmin } })` liefert zusätzlich `admin` (Menü-Einträge, nur Pfade ohne Parameter).
- `<Ansicht admin={(i) => <AdminShell eintraege={admin}>{i}</AdminShell>}>` legt alle Seiten unter `/admin` in den Rahmen. Menü nur mit Recht, gruppiert nach Modul. `/admin` selbst stellt die App (`AdminStart`, `angemeldet: true`).
- `kernelAdmin`: Ablaufplan (k03) unter `/admin/kernel/ablaufplan`, Recht `kernel.admin`.

## Demo und E2E (`demo/`)
- `demo/server.ts`: Kernel mit `blog` (aktiv) und `shop` (inaktiv), Demo-Anmeldung per Cookie `demo=autor|chef|leser`. `demo/main.tsx`: App wie oben.
- `npm run build -w packages/web && npm run demo:build -w packages/web && npm run e2e -w packages/web`: echter Kernel + `vite preview` + Chromium. Braucht ein installiertes `playwright` (keine Paket-Abhängigkeit).

## Tests
`npm test -w packages/web` (Node 26, nach `build`). React wird mit `react-dom/server` geprüft, kein DOM nötig.

## Noch nicht
Preact-Umstellung, Baukasten (f02).
