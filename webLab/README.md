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
| `design/` | `tokens.css` (neutrale Tokens + Looks), `vercel.headers.json`, `NOTICE.template.md`, README mit den Mustern | kev-me, kev-less, kev-active, kev-ct |
| `checkliste.md` | Pflichtpunkte für jede neue Seite (je Punkt: Was, Warum, Vorlage) | Befunde der Prüfung aller Repos |
| `smoke/` | `smoke.mjs`: alle Routen in Chromium, `--headers`, `--ignore-api` | Zusammenführung |
| `tools/cutout.mjs` | Personenmaske per MediaPipe in headless Chromium (nötig: playwright, Modell in `tools/.cache/`) | kev.dev `tools/` |
| `tools/stylize.sh`, `tools/inkify.py` | Foto → Tinte + Raster (ImageMagick) bzw. Schraffur (numpy + Pillow), nach `cutout.mjs` | kev.dev `tools/` |

## Aufteilung von kev.dev

kev.dev war ein Vite-Mehrseiten-Repo mit einer gemeinsamen `src/`. Aufgeteilt in sechs Repos plus den Branch `concept-page` von YourBrand, History je Repo erhalten (`git filter-repo`):

| Repo | Routen | Arbeitsbaum | .git | Commits |
|---|---|---|---|---|
| kev-me | /me, /mockup, /links, /impressum, /datenschutz | 14M | 15M | 241 |
| kev-less | /lessAdhd (#eng/*, #projects, #impressum, #datenschutz), /lessLab, /graph/* | 26M | 20M | 385 |
| kev-ct | /ct-look | 25M | 18M | 321 |
| kev-active | /adhdActivated (+ Unterpfade), /agressiveIntro | 25M | 18M | 308 |
| kev-adhdlab | /adhdLab (+ /adhdLab/*), /tryout | 28M | 22M | 362 |
| kev-legacy | /legacy, /saos (#dev …), /notHosted | 39M | 25M | 219 |
| YourBrand (Branch concept-page) | concept-page/ (früher /yourbrand/) | 1M | – | 9 eigene |

Hinweise:
- `api/` (GitHub-Contribution-Graph, Commit-Stunden) liegt in **kev-less** und **kev-adhdlab**, nicht in kev-me oder kev-legacy. Die gemeinsame Fassung ist `webLab/api-proxy/`.
- `tools/` (Asset-Pipeline: `cutout.mjs`, `stylize.sh`, `inkify.py`) liegt in **kev-me**; die allgemeinen Teile stehen in `webLab/tools/`.
- Gemeinsame Kopien zwischen den Repos (kein Link, jede Änderung muss in jedem Repo einzeln nachgezogen werden): `src/core`, `src/i18n`, `src/legal` und `src/projects` in mehreren Repos; `pages/me/base.css` + `tokens.css` zusätzlich in kev-legacy (für `/legacy`); `src/theme/spill.ts` in kev-me.
- Seitenlinks über Repo-Grenzen (`/legacy`, `/yourbrand/`, `/links` aus anderen Repos, …) müssen auf die neue Domain zeigen, sobald die Repos eigene Hosts haben (`checkliste.md`, Punkt 14).
