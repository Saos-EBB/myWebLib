import { SpielFehler, type Seite, type Spiel } from "./typen";

/**
 * Tic-Tac-Toe, Serie bis 2 Siege. Quelle: S4 hidden/beef/games/tictactoe.handler.ts. Anders als dort setzt der Server
 * die nächste Runde sofort (kein 2,5-s-Timer im Prozess); die letzte Runde bleibt in `letzteRunde` zum Anzeigen.
 */

type Feld = "X" | "O" | null;
export interface TttZustand {
  brett: Feld[];
  dran: Seite;
  siege: { initiator: number; ziel: number };
  runde: number;
  letzteRunde: { brett: Feld[]; gewinner: Seite | "unentschieden" } | null;
}

const LINIEN = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]] as const;

function brettErgebnis(b: Feld[]): "X" | "O" | "unentschieden" | null {
  for (const [a, c, d] of LINIEN) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a] as "X" | "O";
  return b.every((f) => f !== null) ? "unentschieden" : null;
}

export const tictactoe: Spiel<TttZustand> = {
  name: "tictactoe",
  echtzeit: false,
  anfang: () => ({ brett: Array<Feld>(9).fill(null), dran: "initiator", siege: { initiator: 0, ziel: 0 }, runde: 1, letzteRunde: null }),
  zug(s, zug, seite) {
    if (seite !== s.dran) throw new SpielFehler("Nicht dein Zug");
    const pos = (zug as { position?: unknown } | null)?.position;
    // Das Feld prüft der Server: sonst überschreibt ein Client gegnerische Felder oder schreibt neben das Brett.
    if (typeof pos !== "number" || !Number.isInteger(pos) || pos < 0 || pos > 8 || s.brett[pos] !== null) throw new SpielFehler("Ungültiges Feld");
    const brett = [...s.brett];
    brett[pos] = seite === "initiator" ? "X" : "O";
    const erg = brettErgebnis(brett);
    if (erg === null) return { zustand: { ...s, brett, dran: s.dran === "initiator" ? "ziel" : "initiator" }, fertig: false };
    const siege = { ...s.siege };
    const gewinner: Seite | "unentschieden" = erg === "unentschieden" ? "unentschieden" : erg === "X" ? "initiator" : "ziel";
    if (gewinner !== "unentschieden") siege[gewinner]++;
    const letzteRunde = { brett, gewinner };
    if (siege.initiator >= 2 || siege.ziel >= 2) return { zustand: { ...s, brett, siege, letzteRunde }, fertig: true };
    return { zustand: { brett: Array<Feld>(9).fill(null), dran: "initiator", siege, runde: s.runde + 1, letzteRunde }, fertig: false };
  },
  sieger: (s) => (s.siege.initiator >= 2 ? "initiator" : s.siege.ziel >= 2 ? "ziel" : null),
  amZug: (s) => (s.siege.initiator >= 2 || s.siege.ziel >= 2 ? null : s.dran),
  zufallszug(s, zufall) {
    const frei = s.brett.flatMap((f, i) => (f === null ? [i] : []));
    return { position: frei[Math.floor(zufall() * frei.length)] };
  },
  sicht: (s) => ({ brett: s.brett, dran: s.dran, siege: s.siege, runde: s.runde, letzteRunde: s.letzteRunde }),
};
