# @mylib/modul-web-kit

Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte. Handoff: `docs/kernel/module/web-kit.md`. Stand: Schritt 1 (nur Manifest).

- Manifest `src/index.ts`: keine Routen, keine Migrationen, keine Rechte, `daten: "keine"`. Der Kernel legt trotzdem Schema und Rolle `web_kit` an (leer).
- Config (`tenant.module["web-kit"]`): `consent`, `motion`, `lightbox`, `scroll` (Boolean, Standard an). Bewegung bleibt bei `prefers-reduced-motion` immer aus; das macht der Baustein, keine Config.
- Tests: `npm test -w module/web-kit` (mit `KERNEL_TEST_PG` auch gegen Postgres).

Noch nicht (Schritt 2): `webLab/web-kit` als Modul-UI einhängen; Consent schreibt über die Einwilligungs-API des Kernels (k06, Modul `dsgvo`), nicht selbst.
