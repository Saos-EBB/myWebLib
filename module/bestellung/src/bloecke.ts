import { z } from "zod";
import { ThemeSchema, FARBEN_HELL, ALLGEMEIN } from "@mylib/kernel";

/**
 * Block-Schemas der Bestellung für `inhalte` (Port `bloecke_pruefen`, docs/kernel/umstellung/u01-s2.md Schritt 3).
 * Herkunft: Zuschnitt des S2-Blocks `buy` / `options` / `products` (skeletons/s2-product, packages/core/src/types.ts), eigener Code.
 * `werte[<option>.<wert>].tokens` setzt Theme-Farben, solange der Wert gewählt ist; Namen und Werte prüft das Theme-Schema des Kernels,
 * dazu nur Farb-Tokens (kein Abstand, keine Schrift).
 */

const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "slug: a-z, 0-9 und -");
const kurz = (max: number) => z.string().trim().min(1).max(max);

/** Farben des Themes; `line` zählt dazu (steht im Kernel bei den allgemeinen Tokens, weil sein Standard aus `text` gemischt wird). */
const FARB_NAMEN = [...Object.keys(FARBEN_HELL), "line"];
const TokenSchema = ThemeSchema.shape.tokens.unwrap().superRefine((r, ctx) => {
  for (const k of Object.keys(r)) if (Object.hasOwn(ALLGEMEIN, k) && !FARB_NAMEN.includes(k)) ctx.addIssue({ code: "custom", path: [k], message: `nur Farb-Tokens erlaubt (${FARB_NAMEN.join(", ")})` });
});

const WertSchluessel = z.string().regex(/^[a-z][a-z0-9-]{0,30}\.[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/, "<option>.<wert> erwartet");
const WertDaten = z.object({ text: kurz(500).optional(), tokens: TokenSchema.optional() }).strict();

export const KaufenBlock = z.object({
  produkt: Slug,
  knopf: kurz(40).optional(),
  /** Nur Auswahl und Preis, kein Knopf (die Kauf-Handlung steht in einem anderen Block). */
  ohneKnopf: z.boolean().optional(),
  /** Sprung zu Schritt `schritt` der Bühne: Link `#<anker>-<schritt>` (Anker der 3D-Bühne, Standard `story`). */
  sprung: z.object({ label: kurz(60), schritt: z.number().int().min(0).max(100), anker: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/).optional() }).strict().optional(),
  /** Welche Option-Gruppen hier stehen (Schlüssel), Standard alle. */
  optionen: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,30}$/)).max(5).optional(),
  werte: z.record(WertSchluessel, WertDaten).optional(),
}).strict();

export const ZubehoerBlock = z.object({
  titel: kurz(120).optional(),
  produkte: z.array(Slug).min(1).max(20),
}).strict();

export const BLOCK_SCHEMAS = { "bestellung.kaufen": KaufenBlock, "bestellung.zubehoer": ZubehoerBlock } as const;
export type KaufenDaten = z.output<typeof KaufenBlock>;
export type ZubehoerDaten = z.output<typeof ZubehoerBlock>;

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
    if (!schema) { fehler.push({ pfad: `${i}.typ`, meldung: `Block-Typ ${JSON.stringify(b.typ)} gehört nicht zu bestellung` }); return; }
    const r = schema.safeParse(b.daten);
    if (!r.success) for (const x of r.error.issues) fehler.push({ pfad: [i, "daten", ...(x.path as (string | number)[])].join("."), meldung: x.message });
  });
  return fehler.length ? { ok: false, fehler } : { ok: true };
}
