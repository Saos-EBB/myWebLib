# @mylib/web-kit
Kleine Browser-Helfer für Kundenseiten, nur Quelltext (kein Build), per `import … from "@mylib/web-kit"` in Vite-Skeletten.
- `createI18n(de, en)`: DE/EN-Umschalter ohne Reload (`data-i18n`, `data-i18n-attr`), Wahl in localStorage, Standard aus Browsersprache.
- `reveal(elements)`: Klasse `is-in` beim Einscrollen, Startzustand im CSS unter `html.reveal-on`.
- `scrollToEl(el)` + `useSmoothScroll(l)`: Scroll zu Element unter der festen Leiste (`--bar-h`), mit Lenis oder ohne.
- `protectMedia()`: kein Kontextmenü/Ziehen auf Bildern und Videos (nur eine Hürde).
- `calm`: true bei „weniger Bewegung“.
Herkunft: alte Website (privat) (`pages/me/`), ohne Seitenbezug. Keine Kundentexte hier, Wörterbücher gehören in `clients/<slug>/`.
- `hasConsent`/`grantConsent`/`revokeConsent` + `askBeforeLoad` (`consent.ts`): Einwilligung je Fremddienst, Präfix und IDs als Parameter; Hinweis-Dialog vor dem Laden externer Skripte.
- `viewportHeight()` + `makeHeightOnlyResizeFilter()` (`viewport.ts`): 100vh-Probe für gepinnte Szenen, Resize-Filter gegen die Adressleiste.
- `useLenisTicker(...)` + `createIdleLoop(...)` (`smooth.ts`): Lenis im gsap.ticker mit Startup-Gate; Lenis/GSAP als Instanzen übergeben, keine Abhängigkeit.
- `runInWorker(url, job, fallback, transfer)` (`worker.ts`): Modul-Worker mit Hauptthread-Fallback.
- `passwordGate({hash, storageKey})` (`gate.ts`): Passwort-Schranke per SHA-256. Hash ist öffentlich, nur gegen Neugier, langes Passwort.
- `createLightbox()` (`lightbox.ts`): Bildbetrachter mit `<dialog>`, Wischen ab 50 px, Escape.
- `loadGzbin(url)` (`gzbin.ts`): gzip-Binärdatei laden, Promise-Cache mit Retry, liefert ArrayBuffer.
- `protectMedia(extraSelektor?)` + `protect.css`: optionaler weiterer Selektor; CSS gegen Ziehen/Lange-drücken-Menü.
