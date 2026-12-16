import { z } from "zod";

/**
 * Config des Moduls automation (tenant.module.automation). Saos-Werte stehen hier nicht als Zahl fest:
 * `labelsTage` ist ohne Angabe `null` (kein automatisches Löschen), `pruefJeder` ist `null` (Entscheidung Saos 2026-12-16: kein Standard), `laeufeTage` ist ein Vorschlag.
 */
const Kategorie = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/, "Kategorie: a-z, 0-9, _, beginnt mit Buchstabe"),
  /** Name der Aktion, die `automation.aktion` an mail-eingang/kalender meldet. Ohne Angabe kein Aktions-Event. */
  aktion: z.string().regex(/^[a-z][a-z0-9_.-]{0,59}$/, "Aktion: a-z, 0-9, _ . -").optional(),
  /** Anweisung fürs Erzeugen (System-Nachricht). Ohne Angabe wird für die Kategorie nichts erzeugt. */
  prompt: z.string().min(1).max(4000).optional(),
}).strict();

export const AutomationConfig = z.object({
  /** Welche Kategorien ein Mandant hat, legt der Mandant fest: kein Standard. Die Reihenfolge bestimmt die Buchstaben beim Einstufen. */
  kategorien: z.array(Kategorie).min(2).max(26).refine((k) => new Set(k.map((x) => x.name)).size === k.length, "Kategorien doppelt"),
  /** Jedes n-te Label (nach ID-Hash) kommt ins Prüfset. Entscheidung Saos 2026-12-16: kein Standard. `null` = kein Prüfset; der Betreiber setzt den Wert je Kunde. */
  pruefJeder: z.number().int().min(2).max(1000).nullable().default(null),
  /** Aufbewahrung der Läufe in Tagen. Vorschlag 90 aus der Spec, Saos bestätigt. */
  laeufeTage: z.number().int().positive().max(3650).default(90),
  /** Frist für Labels (enthalten Falltext). `null` = kein automatisches Löschen; die Frist legt Saos fest. */
  labelsTage: z.number().int().positive().max(3650).nullable().default(null),
}).strict();
export type AutomationConfig = z.output<typeof AutomationConfig>;
