# @mylib/modul-web-kit

Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte. Handoff: `docs/kernel/module/web-kit.md`. Stand: Schritt 2 (Consent-Adapter).

- Manifest `src/index.ts`: keine Routen, keine Migrationen, keine Rechte, `daten: "keine"`. Der Kernel legt trotzdem Schema und Rolle `web_kit` an (leer).
- Config (`tenant.module["web-kit"]`): `consent`, `motion`, `lightbox`, `scroll` (Boolean, Standard an). Bewegung bleibt bei `prefers-reduced-motion` immer aus; das macht der Baustein, keine Config.
- Tests: `npm test -w module/web-kit` (mit `KERNEL_TEST_PG` auch gegen Postgres).

- Consent `ui/consent.ts` (eigene `tsconfig.ui.json`, Ausgabe `dist/ui`): `hatEinwilligung(zweck)` liest localStorage `mylib-<zweck>-consent` (gleicher Schlüssel wie webLab askBeforeLoad). `entscheide(zweck, version, erteilt, { angemeldet })` speichert immer lokal; angemeldet zusätzlich POST `/api/dsgvo/einwilligungen` (Kernel-Protokoll, k06). Rückgabe = ob der Kernel protokolliert hat.
- Anonyme Besucher: Entscheidung bleibt im Browser. Bewusst KEINE öffentliche Route (Entscheidung Kernel-Thread 07.12.). `zweck` muss `^[a-z][a-z0-9-]{1,40}$` erfüllen, sonst Fehler.

Noch nicht: Banner-UI selbst, Motion/Lightbox/Scroll aus `webLab/web-kit` einhängen.
