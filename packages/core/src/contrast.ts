// Lesbarkeit der Farb-Tokens nach WCAG 2.1 (AA, normaler Text: mindestens 4,5:1).
// Formel: relative Luminanz und Kontrastverhältnis, https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio
// Geprüft werden nur Paare, die style.css wirklich als Text auf Fläche nutzt (fg/soft/muted auf bg und tint,
// accent-fg auf accent, accent und eyebrow als kleine Schrift auf bg). Nur Hex-Farben, alles andere wird übersprungen.

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function luminance(hex: string): number {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const MIN_CONTRAST = 4.5;
const PAIRS: [text: string, surface: string][] = [
  ["fg", "bg"], ["fg", "tint"], ["soft", "bg"], ["soft", "tint"], ["muted", "bg"], ["muted", "tint"],
  ["accent-fg", "accent"], ["accent", "bg"], ["eyebrow", "bg"],
];

/** Fehlertexte für zu schwache Paare, leer wenn alles lesbar ist. */
export function contrastProblems(tokens: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [text, surface] of PAIRS) {
    const a = tokens[text], b = tokens[surface];
    if (!a || !b || !HEX.test(a) || !HEX.test(b)) continue;
    const r = contrastRatio(a, b);
    if (r < MIN_CONTRAST) out.push(`theme.tokens: ${text} (${a}) auf ${surface} (${b}) hat Kontrast ${r.toFixed(2)}:1, nötig ${MIN_CONTRAST}:1`);
  }
  return out;
}
