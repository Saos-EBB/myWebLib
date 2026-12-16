import type { Aufteilung } from "./config";

/**
 * Verteilung des Topfs nach einem Beef als reine Funktion. Quelle: S4 hidden/beef/beef-resolution.service.ts
 * (`computeWinner`). Die Prozentwerte gehören Saos und kommen aus der Config, hier steht kein Standard.
 * Unentschieden verteilt nichts: Einsätze und Wetten werden erstattet (anders als die Quelle, wo der Topf verfiel).
 */

export interface Stimme { readonly waehlerId: string; readonly seite: "initiator" | "ziel"; readonly einsatz: number }

export interface Verteilung {
  readonly gesamt: number;
  readonly siegerAnteil: number;
  readonly stueck: number;
  readonly wetter: readonly { readonly waehlerId: string; readonly betrag: number }[];
}

export function verteile(eingabe: {
  /** Summe der gezahlten Einsätze beider Seiten. */
  readonly pot: number;
  readonly stimmen: readonly Stimme[];
  readonly sieger: "initiator" | "ziel";
  readonly aufteilung: Aufteilung;
}): Verteilung {
  const { pot, stimmen, sieger, aufteilung: a } = eingabe;
  const gesamt = pot + stimmen.reduce((s, v) => s + v.einsatz, 0);
  const siegerAnteil = Math.floor(gesamt * a.gewinnerPct / 100);
  const wetterPct = 100 - a.hausPct - a.gewinnerPct;
  const wetterTopf = Math.floor(gesamt * wetterPct / 100);
  const stueck = Math.floor(gesamt * a.chunkPct / 100);
  const hoechstens = Math.floor(gesamt * a.maxProWetterPct / 100);

  const richtige = stimmen.filter((v) => v.seite === sieger);
  const summe = new Map<string, number>(richtige.map((v) => [v.waehlerId, 0]));
  if (richtige.length > 0 && stueck > 0) {
    let rest = wetterTopf;
    while (rest >= stueck) {
      let verteilt = false;
      for (const v of richtige) {
        const jetzt = summe.get(v.waehlerId)!;
        if (jetzt + stueck <= hoechstens && rest >= stueck) {
          summe.set(v.waehlerId, jetzt + stueck);
          rest -= stueck;
          verteilt = true;
        }
      }
      if (!verteilt) break;
    }
  }
  return { gesamt, siegerAnteil, stueck, wetter: [...summe].filter(([, b]) => b > 0).map(([waehlerId, betrag]) => ({ waehlerId, betrag })) };
}
