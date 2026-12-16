import { z } from "zod";

/**
 * Einzige Stelle, die den Port `orte.im_umkreis` kennt (Form wie module/orte, docs/plan/status/N-orte.md).
 * Weicht der Port einmal ab, wird nur diese Datei angepasst. Entfernung kommt nur als Stufe (S4 `distance-bucket.ts`).
 */
export const STUFEN = ["<5", "<10", "<25", "<50", ">50"] as const;
export type Stufe = (typeof STUFEN)[number];

const Antwort = z.array(z.object({ ortId: z.number().int(), entfernung: z.enum(STUFEN) }));

type Ports = Readonly<Record<string, Readonly<Record<string, (ein: unknown) => Promise<unknown>>>>>;

/** Ist das Modul orte aktiv und bietet den Port? */
export const orteAktiv = (ports: Ports): boolean => typeof ports.orte?.im_umkreis === "function";

/** Orte im Umkreis von `ortId` mit Stufe (Port-Höchstgröße 10000). Ohne orte oder bei unbekanntem Ort: leer. */
export async function imUmkreis(ports: Ports, ortId: number, km: number): Promise<Map<number, Stufe>> {
  const f = ports.orte?.im_umkreis;
  if (!f) return new Map();
  const liste = Antwort.parse(await f({ punkt: { ortId }, km, max: 10000 }));
  return new Map(liste.map((o) => [o.ortId, o.entfernung]));
}

/** Kleiner = näher. Ohne Stufe (Kandidat ohne Ort) kommt zuletzt. */
export const stufenRang = (s: Stufe | null): number => (s === null ? STUFEN.length : STUFEN.indexOf(s));
