/**
 * Zustandsmaschine eines Beefs als reine Funktion. Quelle: S4 hidden/beef/beef-state-machine.service.ts (übersetzt),
 * dazu `wartet_einsatz` (Einsatz noch nicht gebucht) und `abgelehnt` (Moderation).
 */

export const STATUS = ["wartet_einsatz", "freigabe", "wartet", "aktiv", "spiel_bereit", "im_spiel", "beendet", "gekniffen", "abgelehnt"] as const;
export type Status = (typeof STATUS)[number];

export const EREIGNISSE = ["einsatz_ok", "freigeben", "ablehnen", "annehmen", "kneifen", "spielphase", "kampf", "schliessen"] as const;
export type Ereignis = (typeof EREIGNISSE)[number];

/** Laufende Beefs: ein Paar hat höchstens einen (Unique-Index in 001.sql). */
export const LAUFEND: readonly Status[] = ["wartet_einsatz", "freigabe", "wartet", "aktiv", "spiel_bereit", "im_spiel"];
/** Beefs, die Geld halten können (Einsatz gebucht, Pot nicht ausgezahlt). */
export const MIT_POT: readonly Status[] = ["freigabe", "wartet", "aktiv", "spiel_bereit", "im_spiel"];

const UEBERGANG: Readonly<Record<Status, Partial<Record<Ereignis, Status>>>> = {
  wartet_einsatz: { einsatz_ok: "freigabe" },
  freigabe: { freigeben: "wartet", ablehnen: "abgelehnt" },
  wartet: { annehmen: "aktiv", kneifen: "gekniffen" },
  aktiv: { spielphase: "spiel_bereit" },
  spiel_bereit: { kampf: "im_spiel", schliessen: "beendet" },
  im_spiel: { schliessen: "beendet" },
  beendet: {},
  gekniffen: {},
  abgelehnt: {},
};

export class UngueltigerUebergang extends Error {
  override name = "UngueltigerUebergang";
  constructor(readonly von: Status, readonly ereignis: Ereignis) { super(`Ungültiger Übergang: ${von} + ${ereignis}`); }
}

/** Nächster Status oder `null`, wenn das Ereignis im Status nicht erlaubt ist. */
export function uebergang(von: Status, ereignis: Ereignis): Status | null {
  return UEBERGANG[von][ereignis] ?? null;
}

/** Wie `uebergang`, wirft bei verbotenem Übergang. */
export function naechster(von: Status, ereignis: Ereignis): Status {
  const n = uebergang(von, ereignis);
  if (!n) throw new UngueltigerUebergang(von, ereignis);
  return n;
}
