# K12: Theme, Marke, Sprache, i18n

Beleg: Nachr. 41 (#29), Nachr. 18/19 (Tokens) · wartet auf: `k02`

Tokens pro Mandant serverseitig als CSS, ohne Flackern. Wörterbücher typisiert, Standardtexte überschreibbar.

## Inhalt

- Quelle: `packages/core` (Tokens, Kontrast), `webLab/design/tokens.css`, `clients/*/client.json theme`, `clients/*/tenant.json theme`.
- Module bringen ihre Texte als Wörterbuch mit, der Mandant überschreibt.

## PR-Schritte

1. Tokens → CSS vom Server
2. i18n-Wörterbücher pro Modul + Überschreiben
3. Kontrastprüfung beim Start

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- Token mit zu wenig Kontrast → Startwarnung
- fehlender Schlüssel fällt im Test auf

## Snippets aus Reusable

- [`mandanten-theme-server-css`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/mandanten-theme-server-css)
- [`theme-ohne-flackern`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/theme-ohne-flackern)
- [`themes-per-data-attribut`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/themes-per-data-attribut)
- [`eigene-schriften-font-face-tokens`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/eigene-schriften-font-face-tokens)
- [`webfonts-selbst-hosten`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/theme-css/webfonts-selbst-hosten)
- [`kontrast-der-farb-tokens-pruefen`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/kontrast-der-farb-tokens-pruefen)
- [`i18n-typisierte-woerterbuecher`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/i18n-typisierte-woerterbuecher)
- [`standardtexte-ueberschreiben`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/standardtexte-ueberschreiben)

## Ergänzung U-s2: weitere Tokens

Farben je Look: `tint` (zweite Fläche), `muted` (gedämpfter Text), `line-strong` (kräftige Linie), `eyebrow` (kleine Überschrift). Standard sind `color-mix`-Werte aus den Grundfarben, ein Mandant ohne diese Angaben sieht nichts Neues. Allgemein: `radius`, `display-weight`, `display-tracking`. Setzt ein Mandant `muted`, `bg` und `tint` als Hex, warnt der Start bei Kontrast unter 4,5:1 (zusätzlich zu den bisherigen Paaren).
