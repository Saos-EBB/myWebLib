import { SpielFehler, type Seite, type Spiel } from "./typen";

/**
 * Mastermind: beide raten denselben Code gleichzeitig. Quelle: S4 hidden/beef/games/mastermind.handler.ts.
 * Spieler sehen nur die eigenen Tipps, vom Gegner den Fortschritt; Zuschauer bis zum Ende nur Fortschritt (sonst ließe
 * sich der Code aus fremden Tipps ableiten). Der Code verlässt den Server nie.
 */

export const CODE_LAENGE = 4;
export const MAX_TIPPS = 8;
export const FARBEN = ["R", "G", "B", "Y", "P", "O"] as const;
export type Farbe = (typeof FARBEN)[number];

export interface Tipp { code: Farbe[]; exakt: number; teilweise: number; zeit: number }
export interface MmZustand { geheim: Farbe[]; initiator: Tipp[]; ziel: Tipp[]; sieger: Seite | null; runde: number }

const neuerCode = (zufall: () => number): Farbe[] => Array.from({ length: CODE_LAENGE }, () => FARBEN[Math.floor(zufall() * FARBEN.length)]!);

export function bewerte(geheim: readonly Farbe[], tipp: readonly Farbe[]): { exakt: number; teilweise: number } {
  let exakt = 0;
  const g: (Farbe | null)[] = [...geheim];
  const t: (Farbe | null)[] = [...tipp];
  for (let i = 0; i < CODE_LAENGE; i++) if (g[i] === t[i]) { exakt++; g[i] = null; t[i] = null; }
  let teilweise = 0;
  for (let i = 0; i < CODE_LAENGE; i++) {
    if (t[i] === null) continue;
    const j = g.indexOf(t[i] as Farbe);
    if (j !== -1) { teilweise++; g[j] = null; }
  }
  return { exakt, teilweise };
}

const geloest = (t: readonly Tipp[]) => t.some((x) => x.exakt === CODE_LAENGE);
const fertigSeite = (t: readonly Tipp[]) => t.length >= MAX_TIPPS || geloest(t);

export function erstelleMastermind(zufall: () => number = Math.random): Spiel<MmZustand> {
  const neueRunde = (s: MmZustand): MmZustand => ({ geheim: neuerCode(zufall), initiator: [], ziel: [], sieger: null, runde: s.runde + 1 });
  return {
    name: "mastermind",
    echtzeit: true,
    anfang: (z) => ({ geheim: neuerCode(z), initiator: [], ziel: [], sieger: null, runde: 1 }),
    zug(s, zug, seite, jetzt) {
      const tipp = (zug as { tipp?: unknown } | null)?.tipp;
      if (!Array.isArray(tipp) || tipp.length !== CODE_LAENGE || !tipp.every((c) => (FARBEN as readonly unknown[]).includes(c))) throw new SpielFehler("Ungültiger Tipp");
      const eigene = s[seite];
      // Nach Lösung oder MAX_TIPPS ist Schluss, sonst rät man beliebig weiter.
      if (fertigSeite(eigene)) throw new SpielFehler("Keine Versuche mehr");
      const n: MmZustand = { ...s, initiator: [...s.initiator], ziel: [...s.ziel] };
      n[seite].push({ code: tipp as Farbe[], ...bewerte(s.geheim, tipp as Farbe[]), zeit: jetzt });
      if (!fertigSeite(n.initiator) || !fertigSeite(n.ziel)) return { zustand: n, fertig: false };
      const i = geloest(n.initiator), z = geloest(n.ziel);
      if (i && !z) return { zustand: { ...n, sieger: "initiator" }, fertig: true };
      if (z && !i) return { zustand: { ...n, sieger: "ziel" }, fertig: true };
      // Keiner gelöst: neue Runde mit neuem Code (kein Unentschieden).
      if (!i && !z) return { zustand: neueRunde(n), fertig: false };
      const ti = n.initiator.find((x) => x.exakt === CODE_LAENGE)!.zeit;
      const tz = n.ziel.find((x) => x.exakt === CODE_LAENGE)!.zeit;
      if (ti < tz) return { zustand: { ...n, sieger: "initiator" }, fertig: true };
      if (tz < ti) return { zustand: { ...n, sieger: "ziel" }, fertig: true };
      return { zustand: neueRunde(n), fertig: false };
    },
    sieger: (s) => s.sieger,
    amZug: () => null,
    // Fertig = gelöst oder alle Versuche verbraucht; wer fertig ist und auf den Gegner wartet, gewinnt den Timeout.
    hatGehandelt: (s, seite) => fertigSeite(s[seite]),
    sicht(s, betrachter, fertig) {
      const voll = (t: Tipp[]) => ({ tipps: t.map((x) => ({ tipp: x.code, exakt: x.exakt, teilweise: x.teilweise })), geloest: geloest(t), versuche: t.length, verdeckt: false });
      const hell = (t: Tipp[]) => ({ tipps: [] as unknown[], geloest: geloest(t), versuche: t.length, verdeckt: true });
      const sehen = (seite: Seite) => betrachter === seite || fertig;
      return { runde: s.runde, initiator: sehen("initiator") ? voll(s.initiator) : hell(s.initiator), ziel: sehen("ziel") ? voll(s.ziel) : hell(s.ziel) };
    },
  };
}

export const mastermind = erstelleMastermind();
