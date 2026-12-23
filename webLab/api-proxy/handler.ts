// Herkunft: alte Website (privat) api/contributions.ts, api/hours.ts, vite.config.ts (dev-api-contributions).
// EIN gemeinsamer Pfad für Vercel-Route und Vite-Dev-Middleware, damit Entwicklung und Betrieb gleich antworten:
// Erfolg = 200 + JSON mit Cache-Header, jeder Fehler (Netz, Zeitlimit, geändertes Markup) = 502 + JSON `null`.
import type { IncomingMessage, ServerResponse } from "node:http";

/** Der Server-CDN-Cache hält die Antwort eine Stunde und liefert einen Tag lang die alte, während er sie erneuert. */
export const CACHE_CONTROL = "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400";

/** Antwort für einen Abruf. Wirft nie. */
export async function respond<T>(fetcher: () => Promise<T | null>): Promise<Response> {
  const data = await fetcher().catch(() => null);
  if (!data) return Response.json(null, { status: 502 });
  return Response.json(data, { headers: { "cache-control": CACHE_CONTROL } });
}

/**
 * Vercel-Route: `export const GET = routeHandler(() => fetchContributions("nutzer"));`
 * (Datei unter api/, der Dateiname wird zur URL.)
 */
export const routeHandler = <T>(fetcher: () => Promise<T | null>) => () => respond(fetcher);

/** Vite-Plugin-kompatible Dev-Middleware (connect), nutzt dieselbe `respond`-Funktion wie die Route. */
export function devMiddleware<T>(fetcher: () => Promise<T | null>) {
  return async (_req: IncomingMessage, res: ServerResponse) => {
    const r = await respond(fetcher);
    res.statusCode = r.status;
    res.setHeader("content-type", "application/json");
    const cache = r.headers.get("cache-control");
    if (cache) res.setHeader("cache-control", cache);
    res.end(await r.text());
  };
}
