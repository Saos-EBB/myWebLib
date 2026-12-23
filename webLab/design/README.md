# design

Muster, die mehrere Seiten gemeinsam haben, mit Vorlagen zum Kopieren. Pro Muster: wann, kurzes Beispiel, Herkunft. Eine Seite braucht nicht alle. Die Pflichtpunkte für jede neue Seite stehen in `../checkliste.md`.

Dateien: `tokens.css` (Tokens + Looks), `vercel.headers.json` (Security-Header), `NOTICE.template.md`, `security.txt.template`.

## Tokens und Looks
**Wann:** immer. Farben, Schrift, Abstände nur über Namen (`--bg --text --text-soft --accent --glow --on-accent --line`, `--fs-*`, `--s1…--s7`, `--gutter`, `--max`).
```css
:root[data-look="dunkel"] { --bg: #121212; --text: #ececec; }
.card { background: var(--bg); color: var(--text); padding: var(--s4); }
```
Einen weiteren Look = ein weiterer `:root[data-look="…"]`-Block; Kontrast in den Kommentar von `tokens.css` eintragen (Pflicht). Breakpoints stehen dort als dokumentierte Liste (CSS kennt keine Variablen in `@media`). Herkunft: alte Website (privat) `pages/me/tokens.css`.

## Schriften
**Wann:** jede Seite mit eigener Schrift. Selbst hosten (Fontsource), `font-display: swap`, nur die Schriften der ersten Ansicht per Preload, den Rest über Unterbereiche (Subsetting) kürzen, Lizenz in `NOTICE.md`.
```ts
plugins: [
  trimFontFaces({ cssFile: /src\/base\.css$/, families: ["Noto Sans JP"], scan: ["src", "index.html"] }),
  fontPreload({ page: /index\.html$/, fonts: [/^assets\/inter-latin-400-normal-[\w-]+\.woff2$/] }),
]
```
Schriften immer als Datei, nie ins CSS inline (`build.assetsInlineLimit`). Herkunft: alte Website (privat) `vite.config.ts` (`me-font-faces`, `holo-markup`); jetzt `webLab/vite-plugins/font-faces.ts`.

## NOTICE.md
**Wann:** sobald etwas ausgeliefert wird, das nicht von dir ist. Tabellen für Bibliotheken, Modelle, Schriften, Dienste, Bilder/Töne mit Datei, Quelle, Lizenz; nur Ausgeliefertes (nichts für Entferntes). Vorlage: `NOTICE.template.md` (nach alte Website (privat) `NOTICE.md`).

## Reveal und calm
**Wann:** Elemente beim Einscrollen einblenden. Der versteckte Startzustand steht im CSS unter `html.reveal-on`, damit ohne JS und bei „weniger Bewegung“ nichts versteckt bleibt.
```ts
import { reveal, calm } from "@mylib/web-kit";
reveal(document.querySelectorAll(".card"));  // ".card:not(.is-in) { opacity: 0 }" unter .reveal-on
```
Herkunft: alte Website (privat) `pages/me/reveal.ts`, `motion.ts`.

## Lenis + GSAP-Ticker und Startup-Gate
**Wann:** Smooth-Scroll zusammen mit ScrollTrigger. Eine Schleife (Lenis im `gsap.ticker`, `lagSmoothing(0)`); Scrollen erst nach `window.load` UND Intro-Ende, sonst misst ScrollTrigger gepinnte Bereiche vor dem fertigen Layout (Mobil-Rennen).
```ts
await useLenisTicker({ lenis, gsap, scrollTrigger: ScrollTrigger, ready: introDone });
```
Herkunft: alte Website (privat) `pages/lessAdhd/main.ts:69-80, 702-720`; Variante ohne GSAP mit Idle-Stop: kev-active `pages/adhdActivated/aggressive-intro.ts:613-645` (`createIdleLoop`). Code: `web-kit/src/smooth.ts`.

## vh statt svh bei gepinnten Szenen
**Wann:** alles, was mit einem ScrollTrigger-Pin fluchten muss. `100vh` bleibt stabil, wenn die Adressleiste ein-/ausfährt, `innerHeight` und `svh` nicht. Pin-Längen aus `viewportHeight()` rechnen, Szenen im CSS in `vh`.
Herkunft: alte Website (privat) `src/core/viewport.ts`. Code: `web-kit/src/viewport.ts`.

## Alle Dauern in einer Datei
**Wann:** Seiten mit vielen Animationen. Alle JS-Zeiten in einem Objekt, von oben nach unten in Seitenreihenfolge; CSS-Zeiten als Variablen in `:root` (CSS kann nicht aus TS importieren). Zeiten nie in den Modulen anpassen.
```ts
export const TIMINGS = { hero: { hoverPull: 0.75 }, about: { zoom: 1.2 } } as const;
```
Herkunft: alte Website (privat) `src/core/timings.ts`.

## LITE-Modus
**Wann:** Seiten mit schweren Szenen (3D, gepinnt). Beim Laden einmal entscheiden (`matchMedia`), eine Klasse `lite` setzen, beim Überschreiten des Breakpoints neu laden statt live umzubauen, weil die Szenen für einen Modus gebaut werden. Handys bekommen eine flache Liste statt Szenen.
```ts
const Q = "(max-width: 900px)";
export const LITE = matchMedia(Q).matches;
matchMedia(Q).addEventListener("change", () => location.reload());
```
Herkunft: alte Website (privat) `pages/lessAdhd/main.ts:63-67`, `src/core/viewport.ts`.

## Gepinntes Karussell
**Wann:** Projekte als horizontale Folge beim Scrollen. Eine einzige gescrubbte Timeline (Scroll-Distanz gegen Timeline-Einheiten), Mobil als Liste mit Detail-Sheet statt Pin. Nur Beschreibung, kein Code übernommen. Herkunft: alte Website (privat) `src/projects/carousel.ts`, `project-sheet.ts`.

## Scroll-Zoom gleichmäßig
**Wann:** Hineinzoomen, das mit konstanter Geschwindigkeit wirken soll. Exponentiell skalieren: `scale = max ** t`. GSAP tweent linear, also eine Ease `e(t) = (S ** t - 1) / (S - 1)` über `1 → S`; Verschiebung und Skalierung teilen sich dieselbe Ease.
```ts
const ease = (t: number) => (max === 1 ? t : (max ** t - 1) / (max - 1));
```
Herkunft: alte Website (privat) `src/scroll/transition.ts` (Kopfkommentar, Z. 11-14, 142).

## Phone-Mockup-Rahmen mit Neigung
**Wann:** App-Bildschirm in einem Handy-Rahmen zeigen, der sich beim Scrollen neigt und ein-/ausfliegt. Nur Beschreibung: ein fest positionierter 3D-Rahmen (CSS `perspective` + `rotateX/Y`), Inhalt als Bild/Skelett, Winkel aus dem Scroll-Fortschritt. Herkunft: alte Website (privat) `src/projects/scroll-phone.ts`.

## Sprachmenü
**Wann:** mehr als zwei Sprachen. Knopf mit `aria-expanded`, Menü mit `aria-checked`, Escape schließt und gibt den Fokus zurück, Klick außerhalb schließt nur das Menü (Capture-Phase, `stopPropagation`), damit darunter nichts mitklickt. Bei zwei Sprachen reicht `createI18n` aus web-kit.
Herkunft: alte Website (privat) `src/i18n/switcher.ts:28-66`.

## Worker mit Fallback
**Wann:** Rechnung über ~100 ms (Punktewolken, Modelle bauen). Im Modul-Worker, derselbe Code im Hauptthread, wenn es keinen gibt.
```ts
const out = await runInWorker(new URL("./job.worker.ts", import.meta.url), input, compute, [input.buffer]);
```
Herkunft: kev-ct `src/ct/skull.ts:63-78`, `brain.ts:84-98`. Code: `web-kit/src/worker.ts`.

## Geschlossene Zeitformel statt Integration
**Wann:** Abläufe, die „weniger Bewegung“ respektieren müssen. Position/Zustand als reine Funktion der Zeit seit Start (kein Schritt-für-Schritt-Aufsummieren): `state = f(t)`. Dann springt reduced motion einfach auf `f(Ende)`, und Pausieren/Einfrieren ist ein festes `t`.
```ts
const at = calm ? END : (now - start) / 1000; draw(f(at));
```
Herkunft: kev-active `src/contact/skull/skull-scene.ts:13` (Kopfkommentar).

## Asset-Pipeline für Bilder
**Wann:** eigene Fotos im Tuschestil zeigen (Looks färben per CSS, nichts ist eingebrannt).
1. `node webLab/tools/cutout.mjs foto.jpg maske.png`: Personenmaske (braucht playwright; Modell wird einmal nach `tools/.cache/` geladen).
2. `MASK=maske.png webLab/tools/stylize.sh foto.jpg`: schreibt `assets/styled/<name>-ink.webp` und `-tone.webp` (ImageMagick 6).
3. Alternative Schraffur statt Raster: `python3 webLab/tools/inkify.py foto.jpg maske.png out.png` (numpy + Pillow).
Eigene Fotos: Medienschutz (`protectMedia`) und keine erkennbaren Personen ohne Einverständnis (`COVER`/`FLAT` in `stylize.sh`). Herkunft: alte Website (privat) `tools/`.

## security.txt
**Wann:** jede Seite. Datei nach `public/.well-known/security.txt`, Platzhalter ersetzen. `Contact` ist die eigene Adresse als Dienstleister, nicht die des Kunden. Pflichtfelder nach RFC 9116: `Contact` und `Expires` (unter einem Jahr, dann erneuern). Herkunft: RFC 9116, eigene Vorlage.
