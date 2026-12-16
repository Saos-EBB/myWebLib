/**
 * Wörter für die Suche (BM25). Eigener Code; Idee und Regeln (Umlaute falten, camelCase trennen, Stoppwörter de+en,
 * leichtes Stemming, Titel doppelt gewichtet) aus Reusable `llm/suche-rag/bm25-suche-deutsch-englisch` @9b2cd20
 * (Saos' Repo). Rein und ohne Abhängigkeit, damit Index und Anfrage garantiert dieselben Wörter bilden.
 */

const STOPP = new Set((
  // Deutsch
  "aber alle allem allen aller alles als also am an andere auch auf aus bei bin bis bist da dann das dass dein deine dem den der des die dies diese diesem diesen dieser dieses doch dort du durch ein eine einem einen einer eines er es euch euer fuer hat hatte habe haben hier ich ihr ihre im in ist ja jede jedem jeden jeder jedes kann kein keine mehr mein meine mit muss nach nicht noch nun nur ob oder ohne sehr sein seine sich sie sind so ueber um und uns unser unter von vom vor war waren was weil wenn wer wie wir wird wo zu zum zur "
  // Englisch
  + "a about after all also an and any are as at be been but by can for from had has have he her his how i if in into is it its just me my no not of on or our she so than that the their them then there these they this to up was we were what when which who will with would you your").split(/\s+/));

/** Endungen, längste zuerst. Es fallen höchstens zwei Endungen ab, der Stamm bleibt mindestens 4 Zeichen lang. */
const ENDUNGEN = ["ungen", "ung", "lich", "isch", "heit", "keit", "ern", "ing", "en", "er", "es", "em", "ed", "ly", "e", "n", "s"];
const MIN_STAMM = 4;

const faltung: Record<string, string> = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };

/** Klein, Umlaute gefaltet (`Mütze` → `muetze`). camelCase wird vorher getrennt, sonst ginge die Grenze verloren. */
function falte(text: string): string {
  return text
    .replace(/([a-zäöüß0-9])([A-ZÄÖÜ])/g, "$1 $2")
    .toLowerCase()
    .replace(/[äöüß]/g, (z) => faltung[z]!);
}

export function stamm(wort: string): string {
  let w = wort;
  for (let pass = 0; pass < 2; pass++) {
    const e = ENDUNGEN.find((x) => w.endsWith(x) && w.length - x.length >= MIN_STAMM && !(x === "s" && w.endsWith("ss")));
    if (!e) break;
    w = w.slice(0, -e.length);
  }
  return w;
}

/** Wortstämme in Reihenfolge, mit Wiederholungen (für die Häufigkeit). Stoppwörter und Einzelzeichen fallen weg. */
export function tokens(text: string): string[] {
  return (falte(text).match(/[a-z]+|[0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOPP.has(w)).map(stamm);
}

/** Häufigkeit je Stamm; Titel zählt doppelt. `laenge` ist die gewichtete Tokenzahl (für die Längennormierung von BM25). */
export function gewichte(titel: string, text: string): { terme: Map<string, number>; laenge: number } {
  const terme = new Map<string, number>();
  let laenge = 0;
  for (const [s, g] of [[titel, 2], [text, 1]] as const) {
    for (const t of tokens(s)) {
      terme.set(t, (terme.get(t) ?? 0) + g);
      laenge += g;
    }
  }
  return { terme, laenge };
}
