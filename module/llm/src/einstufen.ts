import { createHash } from "node:crypto";
import type { Nachricht } from "./anbieter";

/**
 * Ein-Buchstaben-Klassifizierer (Reusable llm/klassifizierung/ein-buchstaben-klassifizierer-mit-prefix-priming, Idee):
 * Kategorien als A), B), …, das Modell antwortet mit einem Buchstaben. Die letzte Nachricht ist der Anfang der Antwort
 * (Prefix-Priming), dazu maxTokens 1 und Temperatur 0: kurz, billig, deterministisch.
 */
export const BUCHSTABEN = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function einstufPrompt(text: string, labels: readonly string[]): Nachricht[] {
  const liste = labels.map((l, i) => `${BUCHSTABEN[i]}) ${l}`).join("\n");
  return [
    { rolle: "system", text: `Ordne den Text genau einer Kategorie zu. Antworte nur mit dem Buchstaben.\n${liste}` },
    { rolle: "nutzer", text },
    { rolle: "assistent", text: "Kategorie:" },
  ];
}

/** Erster Buchstabe der Antwort → Label; alles andere (kein Buchstabe, außerhalb der Liste) → null. */
export function leseUrteil(antwort: string, labels: readonly string[]): string | null {
  const m = /^\s*\(?([A-Za-z])(?![A-Za-z])/.exec(antwort);
  if (!m) return null;
  const i = BUCHSTABEN.indexOf(m[1]!.toUpperCase());
  return i >= 0 && i < labels.length ? labels[i]! : null;
}

/** Cache-Schlüssel: Modell, Kategorien (Reihenfolge zählt, sie bestimmt die Buchstaben) und Text. Nur der Hash wird gespeichert. */
export function cacheSchluessel(modell: string, labels: readonly string[], text: string): Buffer {
  return createHash("sha256").update(JSON.stringify([modell, labels, text])).digest();
}
