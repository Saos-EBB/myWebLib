/**
 * Token-Lint (f02 Schritt 4, Chat Nachr. 19): Komponenten lesen nur Tokens. Meldet in .css und .tsx
 * feste Farben, Abstände (margin/padding/gap), Schriftgrößen und Schriftfamilien außerhalb von `var(--…)`.
 * Ausnahme pro Zeile mit Begründung: Kommentar `token-lint: erlaubt <Grund>`.
 */
const FARBE_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/;
const BENANNT = /\b(?:red|blue|green|white|black|gray|grey|orange|yellow|purple|pink|brown|navy|teal|silver|gold|maroon|olive|lime|aqua|fuchsia)\b/i;
const FARB_PROP = /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|caret-color|accent-color)$/;
const ABSTAND_PROP = /^(?:margin|padding)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$/;
const LAENGE = /(?:^|[\s(,])-?\d*\.?\d+(?:px|rem|em|vh|vw|pt)\b/;
const ERLAUBT = /token-lint:\s*erlaubt\s+\S/;

/** Entfernt var(...), env(...) samt Inhalt, damit nur feste Werte übrig bleiben. */
function ohneVariablen(wert: string): string {
  let s = wert;
  for (let i = 0; i < 5; i++) s = s.replace(/\b(?:var|env)\([^()]*\)/g, "");
  return s;
}

function pruefeDeklaration(prop: string, wert: string): string | null {
  const p = prop.trim().toLowerCase().replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const w = ohneVariablen(wert);
  if (FARB_PROP.test(p) && (FARBE_LITERAL.test(w) || BENANNT.test(w))) return `feste Farbe in ${p}: ${wert.trim()}`;
  if (ABSTAND_PROP.test(p) && LAENGE.test(w)) return `fester Abstand in ${p}: ${wert.trim()}`;
  if (p === "font-size" && LAENGE.test(w)) return `feste Schriftgröße: ${wert.trim()}`;
  if (p === "font-family" && w.trim() !== "" && !/^(?:inherit|initial|unset)$/.test(w.trim())) return `feste Schrift: ${wert.trim()}`;
  if (p === "font" && /\b\d+(?:px|rem|em|pt)\b|["']/.test(w)) return `feste Schrift in font: ${wert.trim()}`;
  return null;
}

const camel = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function pruefeTokens(datei: string, inhalt: string): string[] {
  const fehler: string[] = [];
  const zeilen = inhalt.split("\n");
  zeilen.forEach((zeile, i) => {
    if (ERLAUBT.test(zeile)) return;
    const ort = `${datei}:${i + 1}`;
    if (datei.endsWith(".css")) {
      const ohneKommentar = zeile.replace(/\/\*.*?\*\//g, "");
      for (const m of ohneKommentar.matchAll(/([a-zA-Z-]+)\s*:\s*([^;{}]+)/g)) {
        const f = pruefeDeklaration(m[1]!, m[2]!);
        if (f) fehler.push(`${ort}: ${f}`);
      }
    } else {
      // TSX: Farb-Literale irgendwo in Strings, dazu style-Objekte `prop: "wert"` bzw. `prop: 12`.
      for (const s of zeile.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)) {
        if (FARBE_LITERAL.test(ohneVariablen(s[2]!))) fehler.push(`${ort}: feste Farbe im Text: ${s[0]}`);
      }
      for (const m of zeile.matchAll(/\b([a-zA-Z]+)\s*:\s*(["'`])([^"'`]*)\2/g)) {
        const f = pruefeDeklaration(camel(m[1]!), m[3]!);
        if (f && !FARBE_LITERAL.test(m[3]!)) fehler.push(`${ort}: ${f}`);
      }
      for (const m of zeile.matchAll(/\b((?:margin|padding|gap|fontSize|rowGap|columnGap)[A-Za-z]*)\s*:\s*(\d*\.?\d+)\b/g)) {
        if (Number(m[2]) !== 0) fehler.push(`${ort}: fester Wert in ${camel(m[1]!)}: ${m[2]}`);
      }
    }
  });
  return fehler;
}
