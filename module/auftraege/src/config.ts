import { z } from "zod";

/**
 * Config des Moduls auftraege (tenant.module.auftraege).
 * `reihenfolge` und `anforderungen` darf der Owner zur Laufzeit ändern (k09, `laufzeit` im Manifest).
 * Saos-Wert bleibt `null`: `aufbewahrungTage` (die Spec sagt „Frist aus config“ ohne Zahl).
 */
export const REGELN = ["qualifikation", "verfuegbar", "wenigste_offene", "reihum"] as const;
export type Regel = (typeof REGELN)[number];

export const Qualifikation = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, "Qualifikation: a-z, 0-9, _ -, beginnt mit Buchstabe");
export const Kategorie = z.string().regex(/^[a-z][a-z0-9_]*$/, "Kategorie: a-z, 0-9, _, beginnt mit Buchstabe").max(100);

export const AuftraegeConfig = z.object({
  /** Reihenfolge der Auswahlschritte. `reihum` steht zuletzt, weil nur es immer genau eine Person liefert. */
  reihenfolge: z.array(z.enum(REGELN)).min(1).max(4)
    .refine((r) => new Set(r).size === r.length, "Regel doppelt")
    .refine((r) => r.at(-1) === "reihum", "reihum muss die letzte Regel sein")
    .default(["qualifikation", "verfuegbar", "wenigste_offene", "reihum"]),
  /** Welche Qualifikationen eine Kategorie verlangt (alle). Kategorie ohne Eintrag: keine Anforderung. Mandantendaten, kein Standard. */
  anforderungen: z.record(Kategorie, z.array(Qualifikation).max(20)).default({}),
  /** Aufbewahrung abgeschlossener Aufträge samt Zuweisungen in Tagen. `null` = nichts wird automatisch gelöscht; die Frist legt Saos fest. */
  aufbewahrungTage: z.number().int().positive().max(3650).nullable().default(null),
}).strict();
export type AuftraegeConfig = z.output<typeof AuftraegeConfig>;
