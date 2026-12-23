# Build-Log

## 2026-12-23 — docs: private source repos named neutrally
**Was:** Herkunftsangaben nannten private Repos (alte Website, Demo-Projekt, früherer Shop, Vorgänger von JoB.BoT). Sie heißen jetzt neutral „privat“; wo es ein öffentliches Gegenstück gibt, steht dessen Name (JoB.BoT, YourBrand.TS). npm test: 964 bestanden, 28 übersprungen, 0 Fehler.
**Nicht gebaut:** keine Links auf private Repos, Commit-Hashes in Herkunftszeilen bleiben.

## 2026-12-23 — docs: no concrete throttle values in public docs
**Was:** Konkrete Drossel-Werte (z. B. Anfragen je Minute und Adresse, Login- und Setup-Drossel) stehen in AGENTS.md und Modul-Doku jetzt nur noch als „gedrosselt“. Sicherheitsparameter gehören nicht in die öffentliche Doku, der Code bleibt unverändert.
**Nicht gebaut:** keine Änderung an Code oder Tests, Historie unverändert.

Neueste Einträge oben. Die frühere, interne Fassung dieser Datei ist nicht Teil des öffentlichen Repos.

## 2026-12-23 — docs: Lasttest-Ergebnisse vor und nach dem Umbau ins README
**Was:** Abschnitt „Performance (load tests)“ / „Leistung (Lasttests)“ in beiden READMEs: Tabelle vorher/nachher (alte Einzel-Implementierungen, Kernel direkt nach dem Umbau, Stand 23.12.2026 nach dem Optimierungs-Loop) und die Messbedingungen (eigener Laptop, 15 W, 12 Kerne, realistischer Mix). Werte aus der Auswertung 19.–23.12.2026.
**Nicht gebaut:** Kein Link auf das Lasttest-Werkzeug (privates Repo), keine Rate-Limit- oder Sicherheitswerte, keine Diagramme.

## 2026-12-23 — docs: LICENSE (All rights reserved)
**Was:** `LICENSE` mit „All rights reserved“: der Code ist nur zum Lesen und Prüfen öffentlich. Im README erklärt.
**Nicht gebaut:** Keine `docs/architecture.md` (gibt es im Repo nicht), daher auch keine CC-BY-4.0-Kennzeichnung. Kein NOTICE für die OFL-Schriften.

## 2026-12-23 — docs: README auf Englisch und Deutsch neu
**Was:** `README.md` (EN) und `README.de.md` (DE) neu, in Ich-Form: vier Zeilen Why · What I built · The hard part · Next, Architektur-Diagramm, Modulvertrag, Lessons learned, Ausprobieren, was nicht im Repo ist, Harness-Ausblick, Lizenz. Zahlen nachgezählt: 35 Ordner unter `module/`, 9 Mandanten unter `clients/`. Die rund 165.000 gelöschten Zeilen stammen aus dem Lösch-Commit der alten Historie (`git diff --shortstat`: 165.737 Zeilen gelöscht). Das alte interne README ist ersetzt; die Übersicht steht weiter in `docs/overview.md`.
**Nicht gebaut:** Kein Screenshot, kein CI-Badge.

## 2026-12-23 — chore: lokale Agenten-Dateien in .gitignore
**Was:** `.claude/`, `CLAUDE.local.md`, `.ua/`, `.cursor/` und `.aider*` in `.gitignore`, damit lokale Agenten-Einstellungen nicht ins Repo kommen. Die `AGENTS.md`-Dateien bleiben, sie sind Doku für Module und Pakete.
**Nicht gebaut:** Keine Prüfung per Hook oder CI.

## 2026-12-23 — fix(docs): tote Verweise auf entfernte Pfade repariert
**Was:** Verweise auf Pfade, die es im öffentlichen Repo nicht gibt (`docs/plan/`, `skeletons/`, `seed/`, `HANDOFF.md`), entfernt oder neutral formuliert. Herkunftsangaben in Kommentaren zeigen jetzt auf `s2-product/…`, `s3-shop/…`, `s4-community/…`; `docs/overview.md` erklärt, dass das die alten Skelette sind. Der Test „YourBrand-Demo unverändert in seed/“ in `bin/loeschen.test.mjs` prüft jetzt nur noch, dass `seed/` nicht im Git ist. `.github/ci/s2-preview.config.ts` gelöscht (importierte das alte S2-Skelett, wurde nirgends benutzt). `seed` aus `.dockerignore` entfernt.
**Nicht gebaut:** Keine eigenen Seed-Daten als Ersatz für `seed/`. Keine inhaltliche Überarbeitung der internen Formulierungen in `docs/kernel/*` (Wellen, Nachrichtennummern).
