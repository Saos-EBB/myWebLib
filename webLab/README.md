# webLab

Was kev.dev gelernt hat und was mehrere Seiten gemeinsam nutzen. Zum Kopieren in Kundenseiten oder neue Seiten, nicht als Abhängigkeit zwischen Repos.

**Vor jeder neuen Seite: [`checkliste.md`](checkliste.md) abarbeiten.**

## Module

| Ordner | Inhalt | Aus |
|---|---|---|
| `web-kit/` | DE/EN-Umschalter ohne Reload, Scroll-Reveal, Scroll-zu-Element, Medienschutz, `calm` | kev.dev `pages/me/` |
| `face-dots/` | Foto → ausgeschnittenes Gesicht → Federpunkte oder ASCII (MediaPipe, im Browser) | kev.dev `packages/face-dots` |
| `vite-plugins/` | `pageUrls` (Mehrseiten-Build ohne Router, URL-Namen), `gitLog` (`virtual:git-log`, letzte Commits) | kev.dev `vite.config.ts` |
| `web-kit/` (neu) | `consent.ts` (Einwilligung je Fremddienst + `askBeforeLoad`), `viewport.ts` (100vh-Probe), `smooth.ts` (Lenis im gsap.ticker + Startup-Gate), `worker.ts` (Worker mit Fallback), `gate.ts` (Passwort-Gate per SHA-256), `lightbox.ts`, `gzbin.ts`, `protect.css` | kev-less, kev-ct, kev-legacy, kev-me |
| `vite-plugins/` (neu) | `font-faces.ts` (`trimFontFaces`, `fontPreload`), `legal-markup.ts` (mehrsprachige statische Rechtsseiten) | kev-me `vite.config.ts` |
| `legal/` | Client-Teil, CSS, Datenformat-Beispiel für die Rechtsseiten (kein Rechtstext) | kev-me `pages/legal/` |
| `api-proxy/` | GitHub-Contributions/Commit-Stunden serverseitig, ein Fehlerpfad für Vercel und Vite-Dev | kev-less `api/` |
| `smoke/` | `smoke.mjs`: alle Routen in Chromium, `--headers`, `--ignore-api` | Zusammenführung |
| `tools/cutout.mjs` | Personenmaske per MediaPipe in headless Chromium (nötig: playwright, Modell in `tools/.cache/`) | kev.dev `tools/` |
| `tools/stylize.sh`, `tools/inkify.py` | Foto → Tinte + Raster (ImageMagick) bzw. Schraffur (numpy + Pillow), nach `cutout.mjs` | kev.dev `tools/` |

## Aufteilung von kev.dev

kev.dev war ein Vite-Mehrseiten-Repo mit einer gemeinsamen `src/`. Aufgeteilt in drei Repos, History je Repo erhalten (`git filter-repo`):

| Repo | Seiten | Hinweis |
|---|---|---|
| `kev-me` | `/me`, `/mockup`, `/links`, `/impressum`, `/datenschutz` | Journey-Daten, GitHub-Stats-API (`api/`), Asset-Werkzeuge (`tools/`), Start `/` → `/me` |
| `kev-legacy` | `/adhdActivated`, `/lessAdhd`, `/ct-look`, `/saos`, `/notHosted`, `/legacy`, Labs | `src/` mit allen alten Modulen, Horror-Spiel, Java, `api/` für den Contribution-Graph |
| `kev-yourbrand` | YourBrand-Plattformkonzept (React + Tailwind) | eigene Vite-App, Seite im Root, eigene Fonts |

Gemeinsam gebliebene Kopien (kein Link zwischen den Repos): `api/` (me, legacy), `base.css`/`tokens.css` (legacy hat eine Kopie für `/legacy`), `src/theme/spill.ts` (me).

Seitenlinks über Repo-Grenzen (`/legacy`, `/yourbrand/`, `/links` aus legacy, …) müssen auf die neue Domain zeigen, sobald die Repos eigene Hosts haben.
