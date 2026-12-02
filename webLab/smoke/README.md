# smoke

Lädt jede Route einer gebauten Seite in Chromium und schlägt fehl bei Konsolenfehlern, `pageerror`s und fehlgeschlagenen Requests (>= 400) desselben Hosts. Pflicht vor jedem Deploy (`webLab/checkliste.md`, Punkt 9).

```bash
npm i -D playwright && npx playwright install chromium   # einmalig
npm run build && npm run preview &                       # gebaute Seite, nicht der Dev-Server
node webLab/smoke/smoke.mjs http://localhost:4173 / /impressum "/seite#abschnitt" --headers
```

- Routen mit Hash und Unterpfaden mitgeben; jede Route wird einmal geladen, kurz gewartet und nach unten gescrollt (löst Lazy-Laden aus).
- `--headers`: prüft zusätzlich CSP (auch Report-Only), `X-Content-Type-Options: nosniff`, `X-Frame-Options` oder `frame-ancestors`, `Referrer-Policy`. Der Vite-Preview setzt keine Header; dafür die Produktions-URL oder einen Proxy mit den Headern der `vercel.json` nehmen.
- `--ignore-api`: Fehler von `/api/*` zählen nicht (Vite-Preview hat keine Funktionen).
- Assets, die erst per Klick geladen werden (Lightbox, Audio, Modelle), lädt das Skript nicht: einmal von Hand durchklicken oder die URLs als Route übergeben.
