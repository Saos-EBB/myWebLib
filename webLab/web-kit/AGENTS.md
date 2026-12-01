# @mylib/web-kit
Kleine Browser-Helfer für Kundenseiten, nur Quelltext (kein Build), per `import … from "@mylib/web-kit"` in Vite-Skeletten.
- `createI18n(de, en)`: DE/EN-Umschalter ohne Reload (`data-i18n`, `data-i18n-attr`), Wahl in localStorage, Standard aus Browsersprache.
- `reveal(elements)`: Klasse `is-in` beim Einscrollen, Startzustand im CSS unter `html.reveal-on`.
- `scrollToEl(el)` + `useSmoothScroll(l)`: Scroll zu Element unter der festen Leiste (`--bar-h`), mit Lenis oder ohne.
- `protectMedia()`: kein Kontextmenü/Ziehen auf Bildern und Videos (nur eine Hürde).
- `calm`: true bei „weniger Bewegung“.
Herkunft: kev.dev (`pages/me/`), ohne Seitenbezug. Keine Kundentexte hier, Wörterbücher gehören in `clients/<slug>/`.
