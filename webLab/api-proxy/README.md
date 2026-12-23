# api-proxy

Server-seitiger Abruf öffentlicher GitHub-Daten (Contribution-Kalender, Commits pro Stunde), damit der Browser des Besuchers nur mit der eigenen Domain spricht (kein Dritter, nichts Neues für die Datenschutzseite). Herkunft: alte Website (privat) `api/`.

- `github-contributions.ts`: `fetchContributions(user)`, `fetchHours(svgUrl)` plus Parser. Benutzername und URL sind Parameter. Jeder Abruf mit `AbortSignal.timeout(5000)`.
- `handler.ts`: `respond(fetcher)` ist der **einzige** Fehlerpfad: Erfolg 200 + `Cache-Control: public, max-age=0, s-maxage=3600, stale-while-revalidate=86400`, jeder Fehler 502 + JSON `null`. `routeHandler` (Vercel) und `devMiddleware` (Vite) rufen beide `respond`, Entwicklung und Betrieb antworten also gleich.

## Einbinden
Vercel, `api/contributions.ts` (der Dateiname wird zur URL; Dateien mit `_` davor werden keine Route):
```ts
import { fetchContributions } from "../webLab/api-proxy/github-contributions.ts";
import { routeHandler } from "../webLab/api-proxy/handler.ts";
export const GET = routeHandler(() => fetchContributions("mein-nutzer"));
```
Vite-Dev (`npm run dev` hat keine Vercel-Funktionen), in `vite.config.ts`:
```ts
{ name: "dev-api", configureServer(server) {
    server.middlewares.use("/api/contributions", devMiddleware(() => fetchContributions("mein-nutzer")));
} }
```
Der Client behandelt `null`/502 als „Block ausblenden“.

## Secrets
Es sind **keine nötig** (öffentliche Daten ohne Token). Falls doch ein Token dazukommt: nur als Server-Umgebungsvariable lesen, **nie** mit `VITE_`-Präfix (alles mit `VITE_` landet im Browser-Bundle), `.env` in `.gitignore`.
