import { SpielFehler, type Spiel } from "./typen";

/**
 * Reaktionsspiel. Quelle: S4 hidden/beef/games/reaction.handler.ts. Anders als dort liegt der GO-Zeitpunkt im Zustand
 * (`goAm`, ms seit Epoche, vom Server beim Kampfbeginn gesetzt), nicht im Speicher eines Prozesses. Der Klick kommt per
 * POST; die Zeit nimmt der Server, nie der Client. Klick vor GO = Fehlstart, diese Seite verliert.
 */

export interface ReaktionZustand {
  goAm: number | null;
  initiatorMs: number | null;
  zielMs: number | null;
  fehlstart: "initiator" | "ziel" | null;
}

/** Vorlauf bis zum frühesten GO (Zeit zum Laden der Seite) und Streuung dazu. */
export const VORLAUF_MS = 3000;
export const STREUUNG_MS = 4800;

export const reaction: Spiel<ReaktionZustand> = {
  name: "reaction",
  echtzeit: true,
  anfang: () => ({ goAm: null, initiatorMs: null, zielMs: null, fehlstart: null }),
  beginn: (s, jetzt, zufall) => ({ ...s, goAm: jetzt + VORLAUF_MS + 200 + Math.floor(zufall() * STREUUNG_MS) }),
  zug(s, _zug, seite, jetzt) {
    if (s.goAm === null) throw new SpielFehler("Das Spiel hat noch nicht begonnen");
    if (s.fehlstart !== null) throw new SpielFehler("Das Spiel ist vorbei");
    // Klick vor GO beendet das Spiel (früher still ignoriert, also gefahrlos Dauerklicken).
    if (jetzt < s.goAm) return { zustand: { ...s, fehlstart: seite }, fertig: true };
    // Nur der erste Klick zählt.
    if (s[seite === "initiator" ? "initiatorMs" : "zielMs"] !== null) return { zustand: s, fertig: false };
    const n = { ...s, [seite === "initiator" ? "initiatorMs" : "zielMs"]: jetzt - s.goAm };
    return { zustand: n, fertig: n.initiatorMs !== null && n.zielMs !== null };
  },
  sieger(s) {
    if (s.fehlstart) return s.fehlstart === "initiator" ? "ziel" : "initiator";
    if (s.initiatorMs === null || s.zielMs === null || s.initiatorMs === s.zielMs) return null;
    return s.initiatorMs < s.zielMs ? "initiator" : "ziel";
  },
  amZug: () => null,
  hatGehandelt: (s, seite) => (seite === "initiator" ? s.initiatorMs : s.zielMs) !== null,
  sicht(s, _b, fertig, jetzt) {
    return {
      // GO gilt erst, wenn die Zeit da ist; bis dahin sagt der Server nur, wie lange es noch dauert (für die Anzeige).
      go: s.goAm !== null && jetzt >= s.goAm,
      goInMs: s.goAm === null ? null : Math.max(0, s.goAm - jetzt),
      initiatorGeklickt: s.initiatorMs !== null, zielGeklickt: s.zielMs !== null,
      fehlstart: s.fehlstart,
      initiatorMs: fertig ? s.initiatorMs : null, zielMs: fertig ? s.zielMs : null,
    };
  },
};
