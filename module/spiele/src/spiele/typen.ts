/**
 * Spiel-Handler als reine Module (kein Zugriff auf DB, Uhr oder Zufall außer über die Parameter).
 * Quelle: S4 hidden/beef/games/*.handler.ts (Interface GameHandler), ohne NestJS und ohne Socket.IO.
 */

export type Seite = "initiator" | "ziel";

/** Ungültiger Zug (falsches Feld, nicht dran, Wahl schon getroffen). Die Meldung darf der Nutzer sehen. */
export class SpielFehler extends Error {
  override name = "SpielFehler";
}

export interface ZugErgebnis<S> { readonly zustand: S; readonly fertig: boolean }

export interface Spiel<S = any> {
  readonly name: string;
  /** true: beide ziehen gleichzeitig (kein „am Zug“). */
  readonly echtzeit: boolean;
  /** Anfangszustand beim Wechsel in die Spielphase. */
  anfang(zufall: () => number): S;
  /** Beide sind bereit, der Kampf beginnt (Reaktionsspiel setzt hier den GO-Zeitpunkt). */
  beginn?(s: S, jetztMs: number, zufall: () => number): S;
  zug(s: S, zug: unknown, seite: Seite, jetztMs: number): ZugErgebnis<S>;
  /** Nur gültig bei `fertig`: Gewinner oder `null` = Unentschieden. */
  sieger(s: S): Seite | null;
  amZug(s: S): Seite | null;
  /** Echtzeit-Spiele: hat diese Seite ihren Teil getan? Entscheidet den Zug-Timeout. */
  hatGehandelt?(s: S, seite: Seite): boolean;
  /** Zug des Servers bei Zeitablauf (nur Rundenspiele). */
  zufallszug?(s: S, zufall: () => number): unknown;
  /** Was `betrachter` sehen darf (nie das Geheimnis, z. B. den Mastermind-Code). */
  sicht(s: S, betrachter: Seite | "zuschauer", fertig: boolean, jetztMs: number): unknown;
}

/** Wer beim Zug-Timeout gewinnt: genau eine Seite hat gehandelt → sie; sonst Rundenspiel → wer nicht am Zug ist; sonst `null`. */
export function zugTimeoutSieger(spiel: Spiel, s: unknown): Seite | null {
  if (spiel.hatGehandelt) {
    const i = spiel.hatGehandelt(s, "initiator");
    const z = spiel.hatGehandelt(s, "ziel");
    if (i === z) return null;
    return i ? "initiator" : "ziel";
  }
  const dran = spiel.amZug(s);
  if (dran === null) return null;
  return dran === "initiator" ? "ziel" : "initiator";
}

export const gegner = (s: Seite): Seite => (s === "initiator" ? "ziel" : "initiator");
