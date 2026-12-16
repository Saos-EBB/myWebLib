/**
 * Wortfilter für den Port `moderation.text_pruefen` (Handoff module/bewertungen.md, Schritt 3).
 * Herkunft: eigene Umsetzung der Idee aus skeletons/s4-community/.../moderation/profanity.service.ts (Leetspeak-Tabelle,
 * zusammengezogene Einzelbuchstaben) und Reusable `wortfilter-mit-leetspeak-normalisierung` (Saos' Repo). Kein Code
 * aus leo-profanity. Ganze Wörter, keine Teilstrings (sonst Fehltreffer wie „Klassiker“).
 */

const LEET: Readonly<Record<string, string>> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "6": "b", "7": "t", "8": "b", "9": "g", "@": "a", "$": "s", "!": "i", "ß": "ss",
};

/** Kleinschreibung, ohne Akzente, Leetspeak aufgelöst. */
export function normalisieren(text: string, ausrufAlsI = true): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[0-9@$!ß]/g, (c) => (c === "!" && !ausrufAlsI ? " " : LEET[c] ?? c));
}

/** Wörter eines Textes: getrennt an allem, was kein Buchstabe ist; Folgen einzelner Buchstaben („s c h e i“) zusammengezogen. */
function woerter(text: string, ausrufAlsI: boolean): string[] {
  const teile = normalisieren(text, ausrufAlsI).split(/[^\p{L}]+/u).filter(Boolean);
  const aus = [...teile];
  let lauf = "";
  for (const t of [...teile, ""]) {
    if (t.length === 1) lauf += t;
    else { if (lauf.length >= 3) aus.push(lauf); lauf = ""; }
  }
  return aus;
}

/** `true`, wenn ein Wort der Liste im Text steht. Ohne Liste (`null`, leer) nie. Meldet nie, welches Wort. */
export function wortTreffer(text: string, liste: readonly string[] | null): boolean {
  if (!liste || liste.length === 0) return false;
  const gesperrt = new Set(liste.map((w) => normalisieren(w).replace(/[^\p{L}]+/gu, "")).filter(Boolean));
  // „!“ steht mal für ein i („sch!ss“), mal ist es Satzzeichen („spam!“): beides prüfen.
  return [true, false].some((a) => woerter(text, a).some((w) => gesperrt.has(w)));
}
