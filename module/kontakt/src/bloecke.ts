import { z } from "zod";

/**
 * Block-Schema des Kontaktformulars für `inhalte` (Port `bloecke_pruefen`, wie bei `bestellung`, U-s3).
 * Damit steht das Formular auf jeder Seite, die der Mandant in `inhalte.fremdeBloecke` freigibt, nicht nur am Ende der Startseite.
 * Alle Felder sind Beschriftungen; Pflichtfelder, Altcha und Empfänger bestimmt das Modul, nicht die Seite.
 */
const kurz = (max: number) => z.string().trim().min(1).max(max);

export const FormularBlock = z.object({
  titel: kurz(120).optional(),
  /** Platzhalter im Feld „Nachricht“. */
  platzhalter: kurz(200).optional(),
  knopf: kurz(40).optional(),
}).strict();
export type FormularDaten = z.output<typeof FormularBlock>;

export const BLOCK_SCHEMAS = { "kontakt.formular": FormularBlock } as const;

export const PruefEin = z.object({ bloecke: z.array(z.object({ typ: z.string(), daten: z.unknown() }).strict()).max(200) }).strict();
export const PruefAus = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ ok: z.literal(false), fehler: z.array(z.object({ pfad: z.string(), meldung: z.string() }).strict()) }).strict(),
]);

/** Prüft eine Liste `{ typ, daten }`. Fehlerpfade: `<index>.typ` oder `<index>.daten.…`. */
export function pruefeBloecke(bloecke: readonly { typ: string; daten: unknown }[]): z.output<typeof PruefAus> {
  const fehler: { pfad: string; meldung: string }[] = [];
  bloecke.forEach((b, i) => {
    const schema = (BLOCK_SCHEMAS as Record<string, z.ZodType>)[b.typ];
    if (!schema) { fehler.push({ pfad: `${i}.typ`, meldung: `Block-Typ ${JSON.stringify(b.typ)} gehört nicht zu kontakt` }); return; }
    const r = schema.safeParse(b.daten ?? {});
    if (!r.success) for (const x of r.error.issues) fehler.push({ pfad: [i, "daten", ...(x.path as (string | number)[])].join("."), meldung: x.message });
  });
  return fehler.length ? { ok: false, fehler } : { ok: true };
}
