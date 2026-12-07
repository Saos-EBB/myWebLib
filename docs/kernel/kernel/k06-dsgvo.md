# K06: DSGVO-Grundgerüst

Beleg: Nachr. 19 (DB + DSGVO als Kernel-Pflicht), Nachr. 27 (daten, export, loeschen), Nachr. 41 (#22) · wartet auf: `k02`, `k04`, `k05`

Aus den `daten`-Blöcken aller Module entstehen Auskunft (Art. 15), Löschung (Art. 17) und das Verarbeitungsverzeichnis (Art. 30) automatisch.

## Inhalt

- Einwilligungen (Consent) speichert der Kernel, mit Version und Zeit.
- Export: Queue-Job ruft `export(personId)` jedes aktiven Moduls, packt ZIP, Mail mit Link.
- Löschen: ruft `loeschen(personId)` jedes Moduls. Daten mit `aufbewahrung: gesetzlich` werden pseudonymisiert oder gesperrt, nicht gelöscht.
- Verarbeitungsverzeichnis: `GET /api/kernel/verarbeitungsverzeichnis` aus den Manifesten.
- Quelle: `skeletons/s4-community/backend/src/modules/core/gdpr` (fasst heute 17 fremde Tabellen an, Nachr. 39 Punkt 3; genau das fällt weg).

## PR-Schritte

1. Consent-Log
2. Export-Job über alle Module
3. Lösch-Ablauf
4. Verarbeitungsverzeichnis

## Stand

Fertig: Schritt 1 #79, 2 #81, 3 #89, 4 im PR „DSGVO Schritt 4“. Gebaut als Kernel-Modul `dsgvo` (`packages/kernel/src/dsgvo`), Details in `packages/kernel/AGENTS.md`. Offen: Mail mit Download-Link (braucht k10), Löschen durch Admin.

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Modul ohne export/loeschen bei personenbezogenen Daten lädt nicht
- Löschen lässt Rechnungen stehen, aber gesperrt

## Snippets aus Reusable

- [`dsgvo-hooks-pro-app`](https://github.com/Saos-EBB/Reusable/tree/main/db/datenschutz-loeschung/dsgvo-hooks-pro-app)
- [`soft-delete-und-pseudonymisierung`](https://github.com/Saos-EBB/Reusable/tree/main/db/datenschutz-loeschung/soft-delete-und-pseudonymisierung)
- [`dsgvo-export-als-queue-job`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/dsgvo-export-als-queue-job)
