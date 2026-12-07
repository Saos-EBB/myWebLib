# K11: Rechtsseiten und AGB-Versionen

Beleg: Nachr. 41 (#27) · wartet auf: `k02`, `k05`

Impressum, Datenschutz, AGB mit Versionen. Zustimmung wird mit Version gespeichert.

## Inhalt

- Datenschutzerklärung zieht den Auszug aus dem Verarbeitungsverzeichnis (k06).
- Quelle: `webLab/legal`, S3 `site.json`, S4 AGB-Seed.

## PR-Schritte

1. Versionen + Zustimmung
2. Seiten + mehrsprachig

## Stand

Schritt 1 im PR „Rechtstexte Schritt 1“: Teil des Kernel-Moduls `dsgvo` (`src/dsgvo/rechtstexte.ts`, `db/dsgvo/004.sql`), Zustimmung über die vorhandenen `einwilligungen`. Details in `packages/kernel/AGENTS.md`. Offen (Schritt 2): Seiten, Datenschutz mit Auszug aus dem Verarbeitungsverzeichnis, Zustimmungs-Hinweis im Frontend.

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- neue AGB-Version fordert erneute Zustimmung

## Snippets aus Reusable

- [`mehrsprachige-rechtsseiten`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/mehrsprachige-rechtsseiten)
