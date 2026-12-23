# @mylib/web

Frontend-Stack für alle Mandanten: Vite + React (später Preact über `preact/compat`), eigener kleiner Router, State über Signals (`@preact/signals-core`). Plan: `docs/kernel/frontend/f01-vite-router.md`.

Stand: f01 fertig (Router + Seiten aus Manifesten, Wächter + fetch-Wrapper, Navigation, Admin-Shell). f02 fertig (`docs/kernel/frontend/f02-baukasten.md`: Atome, Block-Registry, Layouts, Token-Lint).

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
- `erstelleApi({ beiNichtAngemeldet })` → `api(pfad, { methode?, body?, query?, signal?, headers? })`. Nur Pfade unter `/api/`, Cookie nur same-origin, JSON rein/raus, 204 → `undefined`.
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
- `kernelAdmin` (Recht `kernel.admin`): Ablaufplan (k03) `/admin/kernel/ablaufplan`, Einstellungen (k09) `/admin/kernel/einstellungen`, Audit-Log (k07) `/admin/kernel/audit` (`src/kernel-admin.tsx`).
- Einstellungen: Eingabefeld je Feld aus dem JSON-Schema des Kernels (`feldArt`: Text, Zahl, Ganzzahl, Schalter, Auswahl, sonst JSON-Text), Grund optional fürs Audit, „Auf tenant.json zurück“ nur bei geänderten Feldern. Prüfen tut der Kernel; dessen 400-Meldung steht am Feld.
- Audit: Filter Modul/Aktion/Ziel/Akteur (leere werden nicht geschickt), Tabelle neueste zuerst, „Ältere laden“ über `weiter`. Ohne DB im Kernel gibt es die API nicht: die Seiten zeigen dann den 404-Fehler.

## Zustimmung (`src/zustimmung.tsx`, k11)
- `<ZustimmungsHinweis sprache? />` nur für Angemeldete einbinden: holt `GET /api/dsgvo/zustimmung`, zeigt bei offenen Fassungen eine Karte mit Link auf `/dsgvo/<art>` (Server-Seite, neuer Tab) und „Gelesen, ich stimme zu“ (POST je offene Fassung). Nichts offen → rendert nichts.

## Atome (`src/atome/`, `css/atome.css`, f02 Schritt 1)
- Nur was mehrfach gebraucht wird: `Button` (`primaer|sekundaer|leise`, Standard `type="button"`), `Input` (Label, Hinweis, Fehler per id verknüpft), `Card`, `Dialog` (natives `<dialog>`/`showModal`: Fokus-Falle und Escape vom Browser), `Toasts` + `zeigeToast` (Signal-Warteschlange, max. 3, Fehler bleiben bis zum Schließen, `aria-live`).
- Farben, Abstände, Schriften nur aus den k12-Tokens (`GET /api/kernel/theme.css` per `<link>` im `<head>`). Kein Token für Gefahr/Erfolg: Toast-Arten unterscheiden sich in Rolle und Dauer, nicht in Farbe.

## Block-Registry (`src/bloecke.tsx`, f02 Schritt 2)
- Modul mit `ui.bloecke` legt `<modul>/ui/bloecke.tsx` an: `export const bloecke: BlockDef[] = [{ typ: "<modul>.<name>", titel, ansicht }]`.
- App: `ladeBloecke({ module: ui.module, quellen: quellenAusGlob<BlockQuelle>(import.meta.glob("…/module/*/ui/bloecke.tsx"), "bloecke") })`, dann `<BlockRegistryProvider registry>`. Nur aktive Module, Typ-Präfix = Modul, kein Typ doppelt.
- `<Bloecke liste={[{ typ, daten }]} erlaubt? />` rendert eine Seite aus Blöcken (Registry aus dem Kontext, so importiert inhalte kein anderes Modul). Unbekannt, nicht erlaubt oder beim Rendern geworfen → Block fällt weg, `beiProblem` meldet, Rest bleibt.
- Daten prüft das Backend (zod je Block-Typ, inhalte/studio), nicht der Renderer.

## Layouts (`src/layouts.tsx`, f02 Schritt 3)
- Modul mit `ui.layouts` legt `<modul>/ui/layouts.tsx` an: `export const layouts: LayoutDef[] = [{ name: "<modul>.<name>", titel, rahmen }]`. `rahmen` bekommt `navigation` und `children` und ordnet nur an.
- `tenant.json` `layout: "<modul>.<name>"` wählt eins; der Kernel prüft Modul aktiv + `ui.layouts` und gibt es in `/api/kernel/ui` als `layout` weiter.
- App: `ladeLayouts(...)`, `waehleLayout(registry, ui.layout)`. Ohne Wahl oder bei unbekanntem Namen `StandardLayout` (Navigation, darunter `<main>`), unbekannt mit Meldung.

## Token-Lint (`src/token-lint.ts`, f02 Schritt 4)
- `npm run lint:tokens -w packages/web` (läuft in `npm test` mit): `.css` und `.tsx` in `src`, `css`, `demo` (ohne `.test.tsx`). Fehler bei festen Farben (Hex, `rgb()`/`hsl()`/`oklch()` …, benannte Farben in Farb-Eigenschaften), Abständen (`margin`/`padding`/`gap`), `font-size` und `font-family` außerhalb von `var(--…)`/`env(…)`. TSX: Farb-Literale in jedem String, dazu `style`-Werte.
- Ausnahme nur pro Zeile mit Grund: `/* token-lint: erlaubt <Grund> */`.
- Modul-Ordner mit UI kommen später dazu: ihren Pfad an `lint:tokens` anhängen.

## App für Kernel-Kunden (`app/`, U-s4)
- Entwicklungs-/Vorschau-Hülle: `app/main.tsx` ruft nur `starteApp({ …, startseite: false })` (der eine Einstieg, siehe unten) mit `import.meta.glob`-Quellen der Module. Gebaut für den Betrieb wird nicht hier, sondern über `bin/kernel-export.mjs` (auslieferung "kernel" und "app").
- Mandant nur über `MYLIB_TENANT=<slug>` (`app/vite.config.ts`): Marke aus `clients/<slug>/tenant.json`, `logo.svg` und `favicon.png` aus dem Kundenordner (nur diese zwei Dateien), UI und CSS inaktiver Module kommen leer ins Bundle. `npm run app:build -w packages/web` → `app/dist/<slug>`, `npm run app:preview -w packages/web`. Proxy `/api`, `/medien`, `/dsgvo` an `KERNEL_PORT`. Kein Kundencode in `app/`.
- Browser-Prüfung je Kunde: `app/e2e-kunde.mjs <slug>` (siehe `docs/starten.md`).
- Altcha im Browser: `altchaNutzlast(api)` (`src/altcha.ts`) holt `/api/kernel/altcha`, löst die Aufgabe und liefert den Wert für den Header `X-Altcha`.

## Demo und E2E (`demo/`)
- `demo/server.ts`: Kernel mit `blog`, `design` (aktiv) und `shop` (inaktiv), `DEMO_LAYOUT` wie `tenant.json` `layout`, Demo-Anmeldung per Cookie `demo=autor|chef|leser`. `demo/main.tsx`: App wie oben.
- `npm run build -w packages/web && npm run demo:build -w packages/web && npm run e2e -w packages/web`: echter Kernel + `vite preview` + Chromium. Braucht ein installiertes `playwright` (keine Paket-Abhängigkeit).

## Tests
`npm test -w packages/web` (Node 26, nach `build`). React wird mit `react-dom/server` geprüft, kein DOM nötig.

## Noch nicht
Preact-Umstellung.

## Echtzeit (`src/echtzeit.ts`, Handoff k08)
- `verbindeEchtzeit()` öffnet `EventSource` auf `/api/kernel/echtzeit`, `auf((event, daten) => …)` hört auf alles, `schliessen()`. Reconnect mit `Last-Event-ID` macht der Browser.
- `AdminShell` verbindet sich selbst (abschalten: `alarme={false}`) und zeigt `<modul>.alarm`-Events mit `{ text, art? }` als Toast, der stehen bleibt. Die App muss `<Toasts />` rendern.

## U-s1: Kopf/Fuß, Bühne, Static Export
- `StandardLayout` nimmt optional `kopf { name, logo?, href? }` (Marke, die Navigation steht im Kopf) und `fuss { text?, links }`; ohne beide wie vorher. CSS `@mylib/web/css/layout.css`. `Navigation` rendert `#anker`-Einträge (und alles ohne `<RouterProvider>`) als einfache Links (`useRouterOderNull`).
- `BlockDef.ansicht` bekommt zusätzlich `anker?` (Anker der Block-Hülle, wird `id`); `<Bloecke>` reicht `BlockInstanz.anker` durch.
- `src/buehne/` (`dist/buehne`): `studio.ts` (Studio-Licht, Boden, Easing für 3D-Szenen; Herkunft privates Demo-Projekt, Kunden-Szenen importieren `@studio`, der Export aliasiert es hierher), `starteBuehne(sektion, buildScene)` (Scroll-Fortschritt → `update(sp, t, dt)`, setzt `data-bereit`, nichts bei fehlendem WebGL; `schrittFortschritt` ist die getestete Rechnung). `three` ist optionale peerDependency (0.186.1), nur im Bundle, wenn der Kunde eine `scene.ts` hat.
- `src/statisch/` (`dist/statisch`): `rendereSeite` (eine Seite als fertiges HTML mit `react-dom/server`, Theme-Link, Seitendaten als JSON im `<script>`), `Seitenrahmen` (gleicher Baum für Server und Browser), `baueRegistry` (Blöcke der aktiven Module), `insel.tsx` (Browser: `hydrateRoot`, danach Lightbox, Reveal, 3D-Szene; Module und web-kit-Bausteine reicht die generierte Eintrittsdatei von `bin/kernel-export.mjs` herein, `packages/web` importiert kein Modul). Aufgerufen wird das nur vom Export, nicht von einer App.

## Altcha-Löser (`src/altcha.ts`, U-s2)
- `holeAltcha()` holt `GET /api/kernel/altcha`, löst SHA-256 per WebCrypto in Stücken (500 parallel, dann Pause) und gibt die Nutzlast für den Header `X-Altcha` zurück. `loeseAufgabe(aufgabe)` ist der reine Teil. Fehler `AltchaFehler` ohne Interna. Eigener Code, keine Abhängigkeit.
- `altchaNutzlast(api, signal?)` (U-s4): dasselbe über eine `Api` aus `erstelleApi` (Support-Seiten); Fehler `AltchaFehler`.

## Mandanten-App und Anmeldeseite (`src/app.tsx`, `src/konto-seiten.tsx`, U-s2, U-s4, U-app)
- `AnmeldenSeite` (`/konto/anmelden`, die einzige Anmeldeseite): E-Mail und Passwort, bei aktivem zweiten Faktor der Code (`/api/konto/anmelden/zweiter-faktor` mit dem Ticket). Danach `weiter(zielNachAnmeldung(suche, standard))`: `zurueck` nur als eigener Pfad (`sichererZurueck`), ohne Angabe `/admin` (App ohne Startseite: `/`). Meldungen ohne Hinweis, ob die Adresse existiert (401 neutral, 429 „Zu viele Versuche“). „Registrieren“-Link nur bei offener Registrierung (`registrierung`). Passkeys kommen mit `rpId`/`origin` der echten Domain.
- `starteApp({ rahmen, quellen, startseite? })`: der einzige App-Einstieg für alle Kernel-Kunden mit Modul-Seiten. `GET /api/kernel/ui` sagt, welche Module aktiv sind; geladen werden nur deren `ui.seiten`, `ui.admin`, `ui.bloecke` und `ui.layouts`. Eigene Seiten: Konto (`kontoSeiten`, Registrieren nur bei `ui.registrierung`), `/admin`, `kontoAdmin` und `kernelAdmin` als feste Admin-Seiten, `ZustimmungsHinweis` für Angemeldete. Rahmen: Layout des Moduls (`tenant.json layout`) oder `StandardLayout` mit Kopf (Marke) und Fuß (Rechtslinks) aus `rahmen` (`AppRahmen`). Menü `appNavigation`: mit `startseite: true` (auslieferung "kernel", Standard) werden Anker zu `/#anker`; mit `startseite: false` (auslieferung "app") gehört `/` der App und leitet auf den ersten sichtbaren Eintrag (`startZiel`), Gäste sehen Anmelden/Registrieren. Den Einstieg erzeugt `bin/kernel-export.mjs` (kein Modul-Import hier).

## Konto-Seiten (`src/konto-seiten.tsx`, `css/konto.css`, U-s4)
- Feste Seiten der App, wie `kernelAdmin` (kein Modul-UI): `ladeSeiten({ eigene: [...kontoSeiten, ...], festeAdmin: { kernel: kernelAdmin, konto: kontoAdmin } })`.
- `/konto/anmelden` (E-Mail + Passwort, bei aktivem zweiten Faktor danach der Code; Ziel nur über `sichererZurueck`, danach Seite neu laden, damit `/api/kernel/ui` die Rechte kennt), `/konto/registrieren` (Formular nur, wenn `/api/kernel/ui` `registrierung: true` meldet; Antwort ist immer „Konto angelegt, wenn die Adresse gültig ist“), `/konto/abmelden`, `/konto/daten` (k06: Export anfordern und herunterladen, Einwilligungen, Konto löschen mit Passwort und Bestätigung).
- Admin (Recht `konto.admin`): `/admin/konto/nutzer` (Suche, Rollen setzen, sperren/entsperren, jeweils mit Grund) und `/admin/konto/rollen` (anlegen/ändern/löschen, zeigt die vergebbaren Rechte). Der Kernel prüft alles (Owner-Regeln, unbekannte Rechte); die Seite zeigt nur seine Meldung.
- Nicht gebaut: Passwort ändern/zurücksetzen, Zwei-Faktor- und Passkey-Verwaltung, Nutzer anlegen im Admin (API gibt es), Mail ändern.
