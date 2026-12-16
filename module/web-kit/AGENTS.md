# @mylib/modul-web-kit

Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte. Handoff: `docs/kernel/module/web-kit.md`. Stand: live (Consent, Banner, Motion, Scroll, Lightbox).

- Manifest `src/index.ts`: keine Routen, keine Migrationen, keine Rechte, `daten: "keine"`. Der Kernel legt trotzdem Schema und Rolle `web_kit` an (leer).
- Config (`tenant.module["web-kit"]`): `consent`, `motion`, `lightbox`, `scroll` (Boolean, Standard an). Bewegung bleibt bei `prefers-reduced-motion` immer aus; das macht der Baustein, keine Config.
- Tests: `npm test -w module/web-kit` (mit `KERNEL_TEST_PG` auch gegen Postgres).

- Consent `ui/consent.ts` (eigene `tsconfig.ui.json`, Ausgabe `dist/ui`): `hatEinwilligung(zweck)` liest localStorage `mylib-<zweck>-consent` (gleicher Schlüssel wie webLab askBeforeLoad). `entscheide(zweck, version, erteilt, { angemeldet })` speichert immer lokal; angemeldet zusätzlich POST `/api/dsgvo/einwilligungen` (Kernel-Protokoll, k06). Rückgabe = ob der Kernel protokolliert hat.
- Anonyme Besucher: Entscheidung bleibt im Browser. Bewusst KEINE öffentliche Route (Entscheidung Kernel-Thread 07.12.). `zweck` muss `^[a-z][a-z0-9-]{1,40}$` erfüllen, sonst Fehler.

Bausteine (`ui/`, React + `@mylib/web`-Atome, Export `@mylib/modul-web-kit/ui`, CSS `@mylib/modul-web-kit/css/web-kit.css`, nur Tokens, Token-Lint in `npm test`). Das Modul hat `ui: {}`: keine Seiten, keine Block-Registry; die App importiert die Bausteine direkt. Jeder Baustein hat `aktiv` (aus der Config) und rendert bei `false` nichts.
- Config erreicht das Frontend nicht über `/api/kernel/ui`: die App/der Static Export liest sie mit `leseWebKitConfig(tenant.module["web-kit"])` (`src`, zod, Tippfehler wirft, fehlender Eintrag = Standard) und reicht sie als `aktiv`/`config` weiter.
- Consent: `consent.ts` zusätzlich `hatEntschieden`, `stand` (`ja`/`nein`/`offen`), `abonniere`. Ablehnung wird als `"0"` gemerkt (kein Löschen), damit der Banner nicht wiederkommt; `hatEinwilligung` bleibt `=== "1"` (webLab-kompatibel). `consent-banner.tsx`: `EinwilligungsBanner` (Zwecke und Texte sind Kundendaten; „Alle erlauben“ und „Nur Notwendige“ gleiche Button-Variante, nichts vorangekreuzt), `VorDemLaden` (lädt Kinder erst nach Einwilligung, auf dem Server nie), `EinwilligungenVerwalten` (Widerruf auf der Datenschutzseite). Stand liest per `useSyncExternalStore`: Server/Static Export zeigt „offen“, der Browser korrigiert nach dem Hydrieren.
- Motion `motion.ts`: `bewegungErlaubt(config, matchMedia)`, `reveal(elemente, { schwelle }, umgebung)`; `reveal-on` setzt erst das Skript, bei verbotener Bewegung oder ohne IntersectionObserver bleibt nichts versteckt. Versteckt wird per `[data-reveal]` (CSS).
- Scroll `scroll.ts`: `scrolleZu(el, { smooth }, umgebung)`, `meldeSmoothScroll(instanz | null)` (Lenis nur als Schnittstelle), `--bar-h` bleibt frei; bei verbotener Bewegung oder `scroll: false` harter Sprung.
- Lightbox `lightbox.tsx`: auf dem `Dialog`-Atom (Escape, Fokus-Falle vom Browser); `blaettere`, `wischRichtung` (ab 50 px, 1,5-fach waagerecht) getrennt testbar.
- Tests: neben den Unit-Tests (`react-dom/server`, Fake-IntersectionObserver) `ui/consent-kernel.test.ts` gegen Postgres: Kernel mit `konto`, `dsgvo`, `web-kit` über HTTP, Entscheidung und Widerruf landen in `dsgvo.einwilligungen`, Gäste schreiben nichts.

Noch nicht (bewusst, siehe docs/plan/status/F-web-kit.md): `i18n`, `passwordGate`, `loadGzbin`, `runInWorker`, `viewport`, Lenis-/GSAP-Ticker, `protectMedia`, `face-dots` aus webLab; Lightbox an der inhalte-Galerie einhängen (App/U-s1); öffentliche Route für anonyme Einwilligungen.
