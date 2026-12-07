# F02: Frontend: Lego-Baukasten

Beleg: Nachr. 18 (alles atomar, Lego), Nachr. 19 (Tokens → Atome → Blöcke → Layouts → Seiten), Nachr. 43 (Layouts im Manifest) · wartet auf: `k12`, `f01`

Feste Stufen: Tokens → Atome → Blöcke → Layouts → Seiten. Komponenten lesen nur Tokens, nie feste Werte.

## Inhalt

- Atome nur, wo sie mehrfach gebraucht werden: Button, Input, Card, Dialog, Toast (Nachr. 21: „es gibt keine Basis-Atome“).
- Blöcke: Bausteine, die Module über `ui.bloecke` anmelden (für inhalte/studio).
- Layouts: Module melden Layouts im Manifest an, `tenant.json` wählt eins (Nachr. 43).
- Lint/Test: keine Farbwerte, Abstände, Schriften außerhalb der Tokens.

## PR-Schritte

1. Atome
2. Block-Registry
3. Layouts
4. Token-Lint

## Abnahme

- `npm run typecheck && npm test` grün, Tests gegen echtes Postgres wo DB im Spiel ist
- fester Farbwert in einer Komponente → Lint-Fehler
- jeder Button passt zu jeder Palette (Screenshot-Test zweier Mandanten)

## Snippets aus Reusable

- [`confirm-dialog-als-hook`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/overlays-dialoge/confirm-dialog-als-hook)
- [`sheet-und-dialog-responsiv`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/overlays-dialoge/sheet-und-dialog-responsiv)
- [`toast-queue`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/state/toast-queue)
- [`dropdown-klick-daneben-und-suche`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/bausteine-widgets/dropdown-klick-daneben-und-suche)
- [`onboarding-wizard-formular`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/bausteine-widgets/onboarding-wizard-formular)
- [`svg-diagramme-ohne-bibliothek`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/bausteine-widgets/svg-diagramme-ohne-bibliothek)
- [`barrierefreiheit-schrift-kontrast`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/i18n-barrierefreiheit/barrierefreiheit-schrift-kontrast)
