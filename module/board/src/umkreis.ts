import { z } from "zod";

/**
 * Einzige Stelle in board, die den Port `orte.im_umkreis` kennt (Form wie module/orte, docs/plan/status/N-orte.md).
 * Herkunft der Form: module/matching/src/umkreis.ts (dort getrennt kopiert, Module importieren sich nie).
 * Entfernung kommt nur als Stufe (S4 `distance-bucket.ts`), nie als Kilometerwert.
 */
export const STUFEN = ["<5", "<10", "<25", "<50", ">50"] as const;
export type Stufe = (typeof STUFEN)[number];

const Antwort = z.array(z.object({ ortId: z.number().int(), name: z.string(), entfernung: z.enum(STUFEN) }));

type Ports = Readonly<Record<string, Readonly<Record<string, (ein: unknown) => Promise<unknown>>>>>;

/** Ist das Modul orte aktiv und bietet den Port? */
export const orteAktiv = (ports: Ports): boolean => typeof ports.orte?.im_umkreis === "function";

/** Orte im Umkreis von `ortId` mit Stufe (Port-Höchstgröße 10000). Bei unbekanntem Ort: leer. Fehler des Ports gehen durch. */
export async function imUmkreis(ports: Ports, ortId: number, km: number): Promise<Map<number, Stufe>> {
  const f = ports.orte?.im_umkreis;
  if (!f) return new Map();
  const liste = Antwort.parse(await f({ punkt: { ortId }, km, max: 10000 }));
  return new Map(liste.map((o) => [o.ortId, o.entfernung]));
}

/**
 * Gibt es den Ort? `orte` hat keinen Lese-Port, darum `im_umkreis` mit km 1 und max 1: der Ort selbst kommt zuerst (Abstand 0).
 * Unbekannte ID → null. Fehler des Ports gehen durch.
 */
export async function ortPruefen(ports: Ports, ortId: number): Promise<{ ortId: number; name: string } | null> {
  const f = ports.orte?.im_umkreis;
  if (!f) return null;
  const liste = Antwort.parse(await f({ punkt: { ortId }, km: 1, max: 1 }));
  const o = liste.find((x) => x.ortId === ortId);
  return o ? { ortId: o.ortId, name: o.name } : null;
}
