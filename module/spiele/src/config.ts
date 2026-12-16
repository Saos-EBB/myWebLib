import { z } from "zod";

/**
 * Config von `spiele` (tenant.module.spiele). Spielregeln haben Standardwerte aus der Quelle (S4 hidden/beef);
 * Werte mit Geld (`einsatz`, `aufteilung`, `kommentarBonus`) sind `null`, bis Saos sie festlegt, und `wetten` ist aus
 * (Glücksspielrecht AT/DE offen). Ist ein Geldfeld `null`, wird dafür nichts gebucht.
 */

export const SPIELE = ["beef", "teeth", "badges"] as const;
export const SPIELARTEN = ["rps", "tictactoe", "mastermind", "reaction"] as const;
export type Spielart = (typeof SPIELARTEN)[number];

/** Verteilung des Topfs aus Einsätzen und Wetten in Prozent; der Rest (100 - haus - gewinner) geht an richtige Wetter. */
export const Aufteilung = z.object({
  hausPct: z.number().int().min(0).max(100),
  gewinnerPct: z.number().int().min(0).max(100),
  /** Größe eines Wetter-Stücks in Prozent des Topfs. */
  chunkPct: z.number().int().min(1).max(100),
  /** Mehr als so viel Prozent des Topfs bekommt ein Wetter nicht. */
  maxProWetterPct: z.number().int().min(1).max(100),
}).strict().refine((a) => a.hausPct + a.gewinnerPct <= 100, { message: "hausPct + gewinnerPct darf 100 nicht übersteigen" });
export type Aufteilung = z.output<typeof Aufteilung>;

const Geld = z.number().int().positive().max(1_000_000);

export const SpieleConfig = z.object({
  aktiv: z.array(z.enum(SPIELE)).min(1).default([...SPIELE]),
  spielarten: z.array(z.enum(SPIELARTEN)).min(1).default([...SPIELARTEN]),
  /** Coins je Seite. `null` = Beef ohne Einsatz. Saos-Wert (Quelle: 50). */
  einsatz: Geld.nullable().default(null),
  /** Wetten mit Coins. RECHTLICH OFFEN, erst nach Prüfung einschalten. */
  wetten: z.boolean().default(false),
  /** Saos-Wert (Quelle: Haus 10, Gewinner 30, Stück 5, höchstens 20 je Wetter). Nötig, sobald es Einsatz oder Wetten gibt. */
  aufteilung: Aufteilung.nullable().default(null),
  /** Coins je Kommentar (höchstens 3 je Beef und Person). Saos-Wert (Quelle: 5). */
  kommentarBonus: Geld.nullable().default(null),
  zaehneProKette: z.number().int().min(1).max(100).default(15),
  dauerSek: z.object({
    min: z.number().int().positive().default(900),
    max: z.number().int().positive().default(172_800),
    standard: z.number().int().positive().default(86_400),
  }).strict().refine((d) => d.min <= d.standard && d.standard <= d.max, { message: "dauerSek: min <= standard <= max" }).default({ min: 900, max: 172_800, standard: 86_400 }),
  bereitFristSek: z.number().int().min(30).max(86_400).default(1800),
  zugFristSek: z.number().int().min(10).max(86_400).default(180),
  antwortFristStunden: z.number().int().min(1).max(720).default(24),
  exilStunden: z.number().int().min(0).max(720).default(24),
  /** Badge gilt `badgeFaktor` mal die Dauer des Beefs. */
  badgeFaktor: z.number().int().min(1).max(100).default(4),
  kommentarFensterMin: z.number().int().min(0).max(1440).default(5),
}).strict().superRefine((c, ctx) => {
  if (c.wetten && c.einsatz === null) ctx.addIssue({ code: "custom", path: ["wetten"], message: "wetten: true braucht einen einsatz" });
  if ((c.wetten || c.einsatz !== null) && c.aufteilung === null) ctx.addIssue({ code: "custom", path: ["aufteilung"], message: "einsatz/wetten brauchen eine aufteilung (sonst verschwindet das Geld)" });
});
export type SpieleConfig = z.output<typeof SpieleConfig>;
