# webLab

Was meine alte Website gelernt hat und was mehrere Seiten gemeinsam nutzen. Zum Kopieren in Kundenseiten oder neue Seiten, nicht als Abhängigkeit zwischen Repos.

**Vor jeder neuen Seite: [`checkliste.md`](checkliste.md) abarbeiten.**

## Module

| Ordner | Inhalt | Aus |
|---|---|---|
| `web-kit/` | DE/EN-Umschalter ohne Reload, Scroll-Reveal, Scroll-zu-Element, Medienschutz, `calm` | alte Website (privat) `pages/me/` |
| `face-dots/` | Foto → ausgeschnittenes Gesicht → Federpunkte oder ASCII (MediaPipe, im Browser) | alte Website (privat) `packages/face-dots` |
| `vite-plugins/` | `pageUrls` (Mehrseiten-Build ohne Router, URL-Namen), `gitLog` (`virtual:git-log`, letzte Commits) | alte Website (privat) `vite.config.ts` |
| `web-kit/` (neu) | `consent.ts` (Einwilligung je Fremddienst + `askBeforeLoad`), `viewport.ts` (100vh-Probe), `smooth.ts` (Lenis im gsap.ticker + Startup-Gate), `worker.ts` (Worker mit Fallback), `gate.ts` (Passwort-Gate per SHA-256), `lightbox.ts`, `gzbin.ts`, `protect.css` | alte Website (privat), kev-ct, alte Website (privat), alte Website (privat) |
| `vite-plugins/` (neu) | `font-faces.ts` (`trimFontFaces`, `fontPreload`), `legal-markup.ts` (mehrsprachige statische Rechtsseiten) | alte Website (privat) `vite.config.ts` |
| `legal/` | Client-Teil, CSS, Datenformat-Beispiel für die Rechtsseiten (kein Rechtstext) | alte Website (privat) `pages/legal/` |
| `api-proxy/` | GitHub-Contributions/Commit-Stunden serverseitig, ein Fehlerpfad für Vercel und Vite-Dev | alte Website (privat) `api/` |
| `design/` | `tokens.css` (neutrale Tokens + Looks), `vercel.headers.json`, `NOTICE.template.md`, README mit den Mustern | alte Website (privat), alte Website (privat), kev-active, kev-ct |
| `checkliste.md` | Pflichtpunkte für jede neue Seite (je Punkt: Was, Warum, Vorlage) | Befunde der Prüfung aller Repos |
| `smoke/` | `smoke.mjs`: alle Routen in Chromium, `--headers`, `--ignore-api` | Zusammenführung |
| `tools/cutout.mjs` | Personenmaske per MediaPipe in headless Chromium (nötig: playwright, Modell in `tools/.cache/`) | alte Website (privat) `tools/` |
| `tools/stylize.sh`, `tools/inkify.py` | Foto → Tinte + Raster (ImageMagick) bzw. Schraffur (numpy + Pillow), nach `cutout.mjs` | alte Website (privat) `tools/` |

## Aufteilung von alte Website (privat)

alte Website (privat) war ein Vite-Mehrseiten-Repo mit einer gemeinsamen `src/`. Aufgeteilt in sechs Repos plus den Branch `concept-page` von YourBrand.TS, History je Repo erhalten (`git filter-repo`):

| Repo | Routen | Arbeitsbaum | .git | Commits |
|---|---|---|---|---|
| alte Website (privat) | /me, /mockup, /links, /impressum, /datenschutz | 14M | 15M | 241 |
| alte Website (privat) | /lessAdhd (#eng/*, #projects, #impressum, #datenschutz), /lessLab, /graph/* | 26M | 20M | 385 |
| kev-ct | /ct-look | 25M | 18M | 321 |
| kev-active | /adhdActivated (+ Unterpfade), /agressiveIntro | 25M | 18M | 308 |
| kev-adhdlab | /adhdLab (+ /adhdLab/*), /tryout | 28M | 22M | 362 |
| alte Website (privat) | /legacy, /saos (#dev …), /notHosted | 39M | 25M | 219 |
| YourBrand.TS (Branch concept-page) | concept-page/ (früher /yourbrand/) | 1M | – | 9 eigene |

Hinweise:
- `api/` (GitHub-Contribution-Graph, Commit-Stunden) liegt in **alte Website (privat)** und **kev-adhdlab**, nicht in alte Website (privat) oder alte Website (privat). Die gemeinsame Fassung ist `webLab/api-proxy/`.
- `tools/` (Asset-Pipeline: `cutout.mjs`, `stylize.sh`, `inkify.py`) liegt in **alte Website (privat)**; die allgemeinen Teile stehen in `webLab/tools/`.
- Gemeinsame Kopien zwischen den Repos (kein Link, jede Änderung muss in jedem Repo einzeln nachgezogen werden): `src/core`, `src/i18n`, `src/legal` und `src/projects` in mehreren Repos; `pages/me/base.css` + `tokens.css` zusätzlich in alte Website (privat) (für `/legacy`); `src/theme/spill.ts` in alte Website (privat).
- Seitenlinks über Repo-Grenzen (`/legacy`, `/yourbrand/`, `/links` aus anderen Repos, …) müssen auf die neue Domain zeigen, sobald die Repos eigene Hosts haben (`checkliste.md`, Punkt 14).
