# @mylib/core
Steckbrief (`client.schema.json` + `types.ts`, immer beide ändern), `loadClient(dir)` prüft Schema und Querverweise,
`variants(product)` = Kreuzprodukt der Optionen (SKU `slug-wert-…`), `themeCss`, `formatPrice`. `MODULES` = abschaltbare Module, muss zum Schema-enum passen. `owner` (Betreiber) ist Pflicht. Die Tokens in `MAIL_TOKENS` müssen Hex sein, weil sie in Mails landen. Nur Node, CommonJS.
Neues Feld im Steckbrief: Schema, Typ, Test in `src/core.test.ts`.
