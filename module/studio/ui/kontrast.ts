/**
 * Kontrast für die Live-Anzeige im Stil-Editor. Gleiche Formel und Paare wie im Kernel (`packages/kernel/src/theme.ts`,
 * WCAG 2.1 relative Luminanz, https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio). Der Kernel zieht Node-Code mit, darum
 * ist die Formel hier kopiert. Verbindlich prüft das Backend (400 beim Speichern), das hier ist nur die Anzeige.
 */
export const MIN_KONTRAST = 4.5;
export const PAARE: readonly (readonly [text: string, flaeche: string])[] = [["text", "bg"], ["text-soft", "bg"], ["accent", "bg"], ["glow", "bg"], ["on-accent", "accent"]];
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export const istHex = (s: string | undefined): s is string => s !== undefined && HEX.test(s);

/** `#rgb` → `#rrggbb` (das Farbfeld des Browsers will sechs Stellen). */
export function langHex(s: string): string {
  if (!istHex(s)) return s;
  return s.length === 4 ? `#${[...s.slice(1)].map((c) => c + c).join("")}` : s;
}

function luminanz(hex: string): number {
  const h = langHex(hex).slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}

export function kontrast(a: string, b: string): number {
  const [hi, lo] = [luminanz(a), luminanz(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

export interface KontrastZeile { readonly text: string; readonly flaeche: string; readonly wert: number | null; readonly ok: boolean }

/** Je Paar das Verhältnis; `null`, wenn eine Farbe kein Hex ist (nicht prüfbar, das Backend lehnt dann ab). */
export function kontrastZeilen(farben: Readonly<Record<string, string>>): KontrastZeile[] {
  return PAARE.map(([text, flaeche]) => {
    const a = farben[text], b = farben[flaeche];
    if (!istHex(a) || !istHex(b)) return { text, flaeche, wert: null, ok: false };
    const wert = kontrast(a, b);
    return { text, flaeche, wert, ok: wert >= MIN_KONTRAST };
  });
}
