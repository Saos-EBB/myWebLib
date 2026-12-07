# K11: Rechtsseiten und AGB-Versionen

Beleg: Nachr. 41 (#27) · wartet auf: `k02`, `k05`

Impressum, Datenschutz, AGB mit Versionen. Zustimmung wird mit Version gespeichert.

## Inhalt

- Datenschutzerklärung zieht den Auszug aus dem Verarbeitungsverzeichnis (k06).
- Quelle: `webLab/legal`, S3 `site.json`, S4 AGB-Seed.

## PR-Schritte

1. Versionen + Zustimmung
2. Seiten + mehrsprachig

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- neue AGB-Version fordert erneute Zustimmung

## Snippets aus Reusable

- [`mehrsprachige-rechtsseiten`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/mehrsprachige-rechtsseiten)
