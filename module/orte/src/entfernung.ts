/**
 * Entfernung nach außen nur in Stufen (Kilometer), nie in Metern: sonst ließe sich ein Ort aus mehreren Abfragen
 * zurückrechnen. Orte sind öffentliche Stadtmittelpunkte; Nutzer-Module speichern nur `ortId`, nie Koordinaten einer Person.
 * Herkunft: skeletons/s4-community/backend/src/modules/core/cities/distance-bucket.ts (Stufen unverändert).
 */
export type Entfernung = "<5" | "<10" | "<25" | "<50" | ">50";

const STUFEN_KM = [5, 10, 25, 50] as const;

export function entfernungsStufe(km: number): Entfernung {
  const stufe = STUFEN_KM.find((s) => km < s);
  return stufe ? (`<${stufe}` as Entfernung) : ">50";
}
