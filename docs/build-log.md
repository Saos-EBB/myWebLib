# Build-Log

Neueste Einträge oben. Die frühere, interne Fassung dieser Datei ist nicht Teil des öffentlichen Repos.

## 2026-12-23 — chore: lokale Agenten-Dateien in .gitignore
**Was:** `.claude/`, `CLAUDE.local.md`, `.ua/`, `.cursor/` und `.aider*` in `.gitignore`, damit lokale Agenten-Einstellungen nicht ins Repo kommen. Die `AGENTS.md`-Dateien bleiben, sie sind Doku für Module und Pakete.
**Nicht gebaut:** Keine Prüfung per Hook oder CI.

## 2026-12-23 — fix(docs): tote Verweise auf entfernte Pfade repariert
**Was:** Verweise auf Pfade, die es im öffentlichen Repo nicht gibt (`docs/plan/`, `skeletons/`, `seed/`, `HANDOFF.md`), entfernt oder neutral formuliert. Herkunftsangaben in Kommentaren zeigen jetzt auf `s2-product/…`, `s3-shop/…`, `s4-community/…`; `docs/overview.md` erklärt, dass das die alten Skelette sind. Der Test „YourBrand-Demo unverändert in seed/“ in `bin/loeschen.test.mjs` prüft jetzt nur noch, dass `seed/` nicht im Git ist. `.github/ci/s2-preview.config.ts` gelöscht (importierte das alte S2-Skelett, wurde nirgends benutzt). `seed` aus `.dockerignore` entfernt.
**Nicht gebaut:** Keine eigenen Seed-Daten als Ersatz für `seed/`. Keine inhaltliche Überarbeitung der internen Formulierungen in `docs/kernel/*` (Wellen, Nachrichtennummern).
