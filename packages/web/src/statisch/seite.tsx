import { renderToString } from "react-dom/server";
import type { BlockRegistry } from "../bloecke.js";
import { Seitenrahmen, type RahmenDaten, type SeitenDaten } from "./rahmen.js";

/**
 * Static Export (U-s1): eine Seite als fertiges HTML. Wird beim Build in Node aufgerufen (kein Server zur Laufzeit).
 * Der Browser hydriert denselben Baum (`insel.tsx`) mit den Daten aus `<script id="seiten-daten">`.
 */
export interface SeitenOptionen {
  readonly sprache: string;
  readonly seite: SeitenDaten;
  readonly rahmen: RahmenDaten;
  readonly registry: BlockRegistry;
  /** Vite-Dateien des Client-Bundles (aus dem Manifest), mit führendem `/`. */
  readonly assets: { readonly js: readonly string[]; readonly css: readonly string[] };
  /** Öffentliche Adresse, z. B. `https://pizzeria.example` (ohne `/` am Ende). Ohne: kein Canonical, kein og:url. */
  readonly basisUrl?: string;
  /** Pfad der Seite für Canonical, `/` = Startseite. */
  readonly urlPfad: string;
  /** Pfad des Vorschaubilds (og:image), mit `/`. */
  readonly bild?: string;
  readonly favicon?: string;
  /** JSON-LD-Objekt, z. B. LocalBusiness. */
  readonly jsonLd?: Record<string, unknown>;
  /** Wird in den Seiten-Daten für den Browser mitgegeben (Hydrierung). */
  readonly meldung?: (m: string) => void;
  /** `robots`-Meta, z. B. `noindex` für die 404-Seite. */
  readonly robots?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** JSON im <script>: `<` entschärfen, damit `</script>` im Inhalt die Seite nicht verlässt. */
export const jsonImSkript = (v: unknown): string => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

export function rendereSeite(o: SeitenOptionen): string {
  const meldungen: string[] = [];
  const body = renderToString(
    <Seitenrahmen seite={o.seite} rahmen={o.rahmen} registry={o.registry} beiProblem={(m) => { meldungen.push(m); o.meldung?.(m); }} />,
  );
  if (meldungen.length) throw new Error(`Seite '${o.seite.pfad}': ${meldungen.join("; ")}`);
  const url = o.basisUrl ? `${o.basisUrl}${o.urlPfad === "/" ? "/" : o.urlPfad}` : undefined;
  const bild = o.basisUrl && o.bild ? `${o.basisUrl}${o.bild}` : undefined;
  const kopf = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(o.seite.titel)}</title>`,
    o.robots ? `<meta name="robots" content="${esc(o.robots)}">` : "",
    o.seite.beschreibung ? `<meta name="description" content="${esc(o.seite.beschreibung)}">` : "",
    url ? `<link rel="canonical" href="${esc(url)}">` : "",
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${esc(o.seite.titel)}">`,
    o.seite.beschreibung ? `<meta property="og:description" content="${esc(o.seite.beschreibung)}">` : "",
    url ? `<meta property="og:url" content="${esc(url)}">` : "",
    bild ? `<meta property="og:image" content="${esc(bild)}">` : "",
    `<meta name="twitter:card" content="${bild ? "summary_large_image" : "summary"}">`,
    o.favicon ? `<link rel="icon" href="${esc(o.favicon)}">` : "",
    '<link rel="stylesheet" href="/api/kernel/theme.css">',
    ...o.assets.css.map((c) => `<link rel="stylesheet" href="${esc(c)}">`),
    ...o.assets.js.map((j) => `<script type="module" src="${esc(j)}"></script>`),
    o.jsonLd ? `<script type="application/ld+json">${jsonImSkript(o.jsonLd)}</script>` : "",
  ].filter(Boolean).join("\n");
  return `<!doctype html>
<html lang="${esc(o.sprache)}">
<head>
${kopf}
</head>
<body>
<div id="app">${body}</div>
<script id="seiten-daten" type="application/json">${jsonImSkript({ seite: o.seite, rahmen: o.rahmen })}</script>
</body>
</html>
`;
}
