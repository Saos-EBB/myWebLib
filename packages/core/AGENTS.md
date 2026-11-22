# @mylib/core
Steckbrief (`client.schema.json` + `types.ts`, immer beide ändern), `loadClient(dir)` prüft Schema und Querverweise,
`variants(product)` = Kreuzprodukt der Optionen (SKU `slug-wert-…`), `themeCss`, `formatPrice`. `MODULES` = abschaltbare Module, muss zum Schema-enum passen. `owner` (Betreiber) ist Pflicht. Die Tokens in `MAIL_TOKENS` müssen Hex sein, weil sie in Mails landen. Nur Node, CommonJS.
Stufen: `s1` (Typ `StaticClient`) = Steckbrief wie s2 ohne `products`, `commerce`, `modules`, `page.product`, nur Blöcke text/note/list/facts; `s2` = alles; `s3`/`s4` = nur Identität (`ShellClient`). `loadClient` ist für alle als `Client` typisiert, Aufrufer unterscheiden per `tier`.
Neues Feld im Steckbrief: Schema, Typ, Test in `src/core.test.ts`.
