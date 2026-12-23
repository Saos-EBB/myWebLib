import { createHash } from "node:crypto";
import { z } from "zod";
import { Antwort } from "./http/host";
import type { Route } from "./http/router";

/**
 * Tokens pro Mandant als CSS vom Server (Handoff k12 Schritt 1, Chat Nachr. 18/19: Komponenten lesen nur Tokens).
 * Ohne Flackern: die Datei kommt per <link> im <head> (blockiert das Rendern), hell/dunkel folgt
 * `prefers-color-scheme` ohne Skript, `<html data-look="hell|dunkel">` überschreibt.
 * Standardwerte und Namen: webLab/design/tokens.css (Herkunft alte Website (privat) tokens.css).
 */

/**
 * Farben, die sich aus den Grundfarben ableiten (U-s2: S2-Seiten brauchen eine zweite Fläche, einen gedämpften Text, eine kräftige
 * Linie und eine Überschriftfarbe). Standard per color-mix, damit ein Mandant, der sie nicht setzt, nichts Neues sieht; er kann sie setzen.
 */
const ABGELEITET = {
  tint: "color-mix(in srgb, var(--text) 6%, var(--bg))",
  muted: "color-mix(in srgb, var(--text) 60%, var(--bg))",
  "line-strong": "color-mix(in srgb, var(--text) 40%, transparent)",
  eyebrow: "var(--accent)",
} as const;

/** Farben, die je Look anders sind. */
export const FARBEN_HELL = {
  bg: "#f7f7f5", text: "#1a1a1a", "text-soft": "#555555", accent: "#0b5cc7", glow: "#0b5cc7", "on-accent": "#ffffff",
  ...ABGELEITET,
} as const;
export const FARBEN_DUNKEL: Record<keyof typeof FARBEN_HELL, string> = {
  bg: "#121212", text: "#ececec", "text-soft": "#a8a8a8", accent: "#6aa8ff", glow: "#6aa8ff", "on-accent": "#121212",
  ...ABGELEITET,
};
/** Gleich in beiden Looks. */
export const ALLGEMEIN = {
  "font-display": "system-ui, sans-serif", "font-body": "system-ui, sans-serif",
  "fs-body": "clamp(15px, 0.9rem + 0.2vw, 17px)", "fs-small": "12px", "fs-h2": "clamp(28px, 4.5vw, 56px)", "fs-h1": "clamp(44px, 9vw, 128px)",
  s1: "4px", s2: "8px", s3: "16px", s4: "24px", s5: "40px", s6: "64px", s7: "104px",
  gutter: "max(16px, 4vw)", max: "72rem", line: "color-mix(in srgb, var(--text) 18%, transparent)",
  radius: "0", "display-weight": "600", "display-tracking": "0",
} as const;

type Farbe = keyof typeof FARBEN_HELL;
const FARBNAMEN = Object.keys(FARBEN_HELL) as Farbe[];
const ALLE_NAMEN = [...FARBNAMEN, ...Object.keys(ALLGEMEIN)];

// Kein ; { } < > \ @ und kein url(: ein Wert kann die Regel nicht verlassen und nichts nachladen.
const Wert = z.string().min(1).max(200).regex(/^[^;{}<>\\@]*$/, "Zeichen ; { } < > \\ @ nicht erlaubt")
  .refine((v) => !/url\s*\(|expression\s*\(|image-set|import/i.test(v), "url(), expression(), image-set, import nicht erlaubt");
const bekannt = (namen: readonly string[]) => z.record(z.string(), Wert).superRefine((r, ctx) => {
  for (const k of Object.keys(r)) if (!namen.includes(k)) ctx.addIssue({ code: "custom", path: [k], message: `unbekanntes Token '${k}' (erlaubt: ${namen.join(", ")})` });
});

export const ThemeSchema = z.object({
  /** Look ohne Wahl der Besucherin: `hell` (Standard) oder `dunkel`. `dunkel` gilt für :root, bis `data-look="hell"` umschaltet (bewusst kein `prefers-color-scheme`-Umschalter). */
  standardLook: z.enum(["hell", "dunkel"]).optional(),
  tokens: bekannt(ALLE_NAMEN).optional(),
  dunkel: bekannt(FARBNAMEN).optional(),
  /** Selbst gehostete Schriften (keine Google-Fonts-Anfrage, DSGVO). Datei liegt im Frontend unter /fonts/. */
  schriften: z.array(z.object({
    familie: z.string().regex(/^[A-Za-z0-9 -]{1,60}$/),
    datei: z.string().regex(/^\/fonts\/[a-z0-9_.-]+\.woff2$/, "nur /fonts/<name>.woff2"),
    gewicht: z.string().regex(/^\d{3}( \d{3})?$/).optional(),
    stil: z.enum(["normal", "italic"]).optional(),
  }).strict()).optional(),
}).strict();
export type Theme = z.infer<typeof ThemeSchema>;

export interface ThemeErgebnis {
  /** Wirksame Werte: Standard + Mandant. */
  readonly hell: Readonly<Record<string, string>>;
  readonly dunkel: Readonly<Record<string, string>>;
  readonly css: string;
  readonly etag: string;
}

const block = (sel: string, werte: Record<string, string>) =>
  `${sel}{${Object.entries(werte).map(([k, v]) => `--${k}:${v}`).join(";")}}`;

export function baueTheme(t: Theme = {}): ThemeErgebnis {
  const eigene = t.tokens ?? {};
  const hell: Record<string, string> = { ...ALLGEMEIN, ...FARBEN_HELL };
  for (const [k, v] of Object.entries(eigene)) hell[k] = v;
  // Dunkel: Standard-Dunkel, außer der Mandant hat die Farbe hell gesetzt und dunkel nicht – dann bleibt seine Farbe
  // (eine Marke ohne Dunkel-Angabe soll nicht plötzlich blau werden).
  const dunkelFarben: Record<string, string> = {};
  for (const f of FARBNAMEN) dunkelFarben[f] = t.dunkel?.[f] ?? (t.dunkel === undefined && eigene[f] !== undefined ? eigene[f]! : FARBEN_DUNKEL[f]);
  const allgemein = Object.fromEntries(Object.entries(hell).filter(([k]) => !FARBNAMEN.includes(k as Farbe)));
  const hellFarben = Object.fromEntries(FARBNAMEN.map((f) => [f, hell[f]!]));
  const fonts = (t.schriften ?? []).map((s) =>
    `@font-face{font-family:"${s.familie}";src:url("${s.datei}") format("woff2");font-weight:${s.gewicht ?? "400"};font-style:${s.stil ?? "normal"};font-display:swap}`);
  const farbBloecke = t.standardLook === "dunkel"
    ? [
      block(':root,:root[data-look="dunkel"]', dunkelFarben),
      block(':root[data-look="hell"]', hellFarben),
    ]
    : [
      block(':root,:root[data-look="hell"]', hellFarben),
      `@media (prefers-color-scheme:dark){${block(':root:not([data-look="hell"])', dunkelFarben)}}`,
      block(':root[data-look="dunkel"]', dunkelFarben),
    ];
  const css = [...fonts, block(":root", allgemein), ...farbBloecke, ""].join("\n");
  const etag = `"${createHash("sha256").update(css).digest("base64url").slice(0, 22)}"`;
  return { hell, dunkel: { ...hell, ...dunkelFarben }, css, etag };
}

/** GET /api/kernel/theme.css, öffentlich. ETag + 304, kurz cachebar. */
export function themeRoute(t: ThemeErgebnis): Route {
  const body = Buffer.from(t.css);
  return {
    methode: "GET", pfad: "/api/kernel/theme.css", oeffentlich: true,
    handler: (a) => {
      const kopf = { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=300", ETag: t.etag };
      if (a.req.headers["if-none-match"] === t.etag) return new Antwort(304, undefined, kopf);
      return new Antwort(200, body, kopf);
    },
  };
}

// Kontrast nach WCAG 2.1 (Handoff k12 Schritt 3). Herkunft der Formel: packages/core/src/contrast.ts
// (relative Luminanz, https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio). Nur Hex-Farben, alles andere wird übersprungen.
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
function luminanz(hex: string): number {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}
export function kontrast(a: string, b: string): number {
  const [hi, lo] = [luminanz(a), luminanz(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
/** AA für normalen Text. */
export const MIN_KONTRAST = 4.5;
/** Paare Text/Fläche laut webLab/design/tokens.css: Text, Akzent und Glow müssen auf bg lesbar sein, on-accent auf accent. */
export const KONTRAST_PAARE: readonly (readonly [text: Farbe, flaeche: Farbe])[] = [["text", "bg"], ["text-soft", "bg"], ["accent", "bg"], ["glow", "bg"], ["on-accent", "accent"]];
/** Zusätzlich bei gesetzten Hex-Werten (U-s2): gedämpfter Text auf beiden Flächen. */
const ZUSATZ_PAARE: readonly (readonly [text: Farbe, flaeche: Farbe])[] = [["muted", "bg"], ["muted", "tint"]];

/** Warnungen für zu schwache Paare in beiden Looks, leer = alles lesbar. */
export function kontrastWarnungen(t: Pick<ThemeErgebnis, "hell" | "dunkel">): string[] {
  const aus: string[] = [];
  for (const [look, w] of [["hell", t.hell], ["dunkel", t.dunkel]] as const) {
    for (const [text, flaeche] of [...KONTRAST_PAARE, ...ZUSATZ_PAARE]) {
      const a = w[text], b = w[flaeche];
      if (!a || !b || !HEX.test(a) || !HEX.test(b)) continue;
      const k = kontrast(a, b);
      if (k < MIN_KONTRAST) aus.push(`theme ${look}: ${text} (${a}) auf ${flaeche} (${b}) hat Kontrast ${k.toFixed(2)}:1, nötig ${MIN_KONTRAST}:1`);
    }
  }
  return aus;
}
