# legal

Statische Impressum-/Datenschutz-Seiten, mehrsprachig und ohne JS lesbar. Herkunft: alte Website (privat) (`pages/legal/`, Plugin `legal-markup`). Es stehen **keine Rechtstexte** hier, nur das Datenformat.

## Einbinden
1. Texte als `LegalTexts` schreiben (Form: `legal-content.example.ts`: Dokument → Sprache → `{ title, html }`, Abschnitte als `<h2>`).
2. Zwei Seiten anlegen, je mit `<body data-doc="IMPRESSUM">` bzw. `DATENSCHUTZ`, `<main class="legal"><!-- legal-content --></main>`, Footer-Links auf beide Seiten.
3. In `vite.config.ts`: `legalMarkup({ texts: LEGAL, langs: ["de", "en"], pages: "pages/legal/", hide: { DATENSCHUTZ: [/^Musik/] } })` aus `webLab/vite-plugins/legal-markup.ts`. `hide` lässt Abschnitte weg, die diese Seite nicht betreffen (Datenschutztext = Code, siehe `webLab/checkliste.md`).
4. Im Seiten-Skript `initLegalPage({ currentLang, langEvent: LANG_EVENT, titles })` aus `legal.ts`; `legal.css` einbinden (braucht die Tokens aus `webLab/design/tokens.css`).
5. Mit Einwilligungen (`web-kit/consent.ts`): Widerruf auf der Datenschutzseite anbieten (`revokeConsent`).
