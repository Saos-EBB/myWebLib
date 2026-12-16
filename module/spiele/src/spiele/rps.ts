import { SpielFehler, type Spiel } from "./typen";

/** Schere-Stein-Papier-Echse-Spock. Quelle: S4 hidden/beef/games/rps.handler.ts. */

export type Wahl = "rock" | "paper" | "scissors" | "lizard" | "spock";
export interface RpsZustand { initiator: Wahl | null; ziel: Wahl | null }

const BESIEGT: Record<Wahl, readonly [Wahl, Wahl]> = {
  rock: ["lizard", "scissors"], paper: ["rock", "spock"], scissors: ["paper", "lizard"],
  lizard: ["spock", "paper"], spock: ["scissors", "rock"],
};

export const rps: Spiel<RpsZustand> = {
  name: "rps",
  echtzeit: true,
  anfang: () => ({ initiator: null, ziel: null }),
  zug(s, zug, seite) {
    const wahl = (zug as { wahl?: unknown } | null)?.wahl;
    if (typeof wahl !== "string" || !Object.prototype.hasOwnProperty.call(BESIEGT, wahl)) throw new SpielFehler("Ungültige Wahl");
    // Eine gesetzte Wahl bleibt: sonst ließe sich nach dem Blick auf die Runde umentscheiden.
    if (s[seite] !== null) throw new SpielFehler("Wahl bereits getroffen");
    const n = { ...s, [seite]: wahl as Wahl };
    return { zustand: n, fertig: n.initiator !== null && n.ziel !== null };
  },
  sieger(s) {
    if (!s.initiator || !s.ziel || s.initiator === s.ziel) return null;
    return BESIEGT[s.initiator].includes(s.ziel) ? "initiator" : "ziel";
  },
  amZug: () => null,
  hatGehandelt: (s, seite) => s[seite] !== null,
  sicht(s, betrachter, fertig) {
    const beide = s.initiator !== null && s.ziel !== null;
    return {
      initiatorGewaehlt: s.initiator !== null, zielGewaehlt: s.ziel !== null,
      // Die eigene Wahl sieht man, die des Gegners erst, wenn beide gewählt haben.
      eigene: betrachter === "zuschauer" ? null : s[betrachter],
      initiator: beide || fertig ? s.initiator : null,
      ziel: beide || fertig ? s.ziel : null,
    };
  },
};
