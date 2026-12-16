import { z } from "zod";

/**
 * Block-Schemas: ein zod-Schema pro Block-Typ (Handoff module/inhalte.md, Schritt 1).
 * Gespeichert wird jeder Block als `{ typ: "inhalte.<name>", daten }`, wie ihn die Block-Registry im Frontend
 * rendert (packages/web/src/bloecke.tsx, f02). Die Schemas hier prüfen `daten`.
 * Felder aus dem S2-Steckbrief (packages/core/src/types.ts: Step, Section menu/gallery), deutsch benannt.
 * Alle Objekte `strict`: ein Tippfehler im Feldnamen wird beim Speichern abgelehnt statt still verworfen.
 */

const kurz = z.string().trim().min(1).max(200);
const lang = z.string().trim().min(1).max(5000);

/**
 * Bildquelle: Pfad unter `/` (Dateien des Mandanten, später `medien`) oder https-URL.
 * Kein `javascript:`/`data:` und kein `//host` (protokoll-relativ), weil der Wert im HTML landet.
 */
export const BildQuelle = z.string().max(500).refine(
  (s) => (s.startsWith("/") && !s.startsWith("//")) || /^https:\/\/[^\s/]+\//.test(s),
  "Bild nur als Pfad unter / oder https-URL",
).refine((s) => !/[\s"'<>\\]/.test(s), "Bildpfad ohne Leerzeichen, Anführungszeichen, <, > oder \\");

export const Bild = z.object({ src: BildQuelle, alt: z.string().trim().max(300), beschriftung: kurz.optional() }).strict();

/** Sprung-Anker eines Blocks (`#karte`): wird `id` im HTML, darum nur Kleinbuchstaben, Ziffern, Bindestrich. */
export const ANKER = /^[a-z][a-z0-9-]{0,40}$/;

export const TextBlock = z.object({
  ueberzeile: kurz.optional(),
  titel: kurz.optional(),
  text: lang,
}).strict();

export const BildBlock = Bild;

export const GalerieBlock = z.object({
  ueberzeile: kurz.optional(),
  titel: kurz.optional(),
  text: lang.optional(),
  bilder: z.array(Bild).min(1).max(60),
}).strict();

const Cent = z.number().int().min(0).max(10_000_000);
const Gericht = z.object({
  name: kurz,
  text: lang.optional(),
  /** Mehrere Preise nur mit `spalten` in der Kategorie (z. B. klein/groß), gleich viele. */
  preisCent: z.union([Cent, z.array(Cent).min(1).max(6)]).optional(),
  tags: z.array(kurz).max(10).optional(),
  /** Codes aus `allergene` des Blocks. Fehlt das Feld: unbekannt; [] = keine. */
  allergene: z.array(z.string().min(1).max(3)).max(20).optional(),
}).strict();
const Kategorie = z.object({
  titel: kurz,
  text: lang.optional(),
  spalten: z.array(kurz).min(2).max(6).optional(),
  gerichte: z.array(Gericht).min(1).max(200),
}).strict();

export const SpeisekarteBlock = z.object({
  ueberzeile: kurz.optional(),
  titel: kurz.optional(),
  text: lang.optional(),
  hinweis: lang.optional(),
  /** Filter nach Kategorie, Merkmal (`tags`) und „ohne Allergen“. Erscheinen erst nach dem Hydrieren, ohne JS ist alles sichtbar. */
  filter: z.boolean().optional(),
  /** Legende, z. B. AT-Codes A–R. */
  allergene: z.array(z.object({ code: z.string().regex(/^[A-Z]{1,3}$/), label: kurz }).strict()).max(30).optional(),
  kategorien: z.array(Kategorie).min(1).max(50),
}).strict().superRefine((b, ctx) => {
  const codes = new Set((b.allergene ?? []).map((a) => a.code));
  if (codes.size !== (b.allergene ?? []).length) ctx.addIssue({ code: "custom", path: ["allergene"], message: "Allergen-Code doppelt" });
  b.kategorien.forEach((k, i) => k.gerichte.forEach((g, j) => {
    const pfad = ["kategorien", i, "gerichte", j];
    for (const a of g.allergene ?? []) {
      if (!codes.has(a)) ctx.addIssue({ code: "custom", path: [...pfad, "allergene"], message: `Allergen '${a}' fehlt in der Legende` });
    }
    const n = Array.isArray(g.preisCent) ? g.preisCent.length : 1;
    if (Array.isArray(g.preisCent) && n !== (k.spalten?.length ?? 0)) {
      ctx.addIssue({ code: "custom", path: [...pfad, "preisCent"], message: "Mehrere Preise brauchen gleich viele spalten in der Kategorie" });
    }
  }));
});

const Fakt = z.object({ label: kurz, wert: kurz }).strict();

/** Liste von Angaben wie „Gewicht: 410 g“ (S2 page.specs, Block facts). */
export const FaktenBlock = z.object({
  ueberzeile: kurz.optional(),
  titel: kurz.optional(),
  eintraege: z.array(Fakt).min(1).max(40),
}).strict();

/**
 * Block eines anderen Moduls (z. B. `bestellung.kaufen`). Hier nur die Hülle: den Inhalt prüft das Modul über seinen Port
 * `bloecke_pruefen`, und der Typ muss in der Config unter `fremdeBloecke` stehen (src/index.ts).
 */
export const FREMDER_TYP = /^[a-z][a-z0-9-]{0,30}\.[a-z][a-z0-9_-]{0,30}$/;
export const FremderBlock = z.object({ typ: z.string().regex(FREMDER_TYP, "Typ <modul>.<name>"), daten: z.unknown() }).strict();

/** Ein Schritt der Scroll-Story. hinweis/liste/fakten entsprechen den S2-Blöcken note/list/facts im Schritt. */
const Schritt = z.object({
  ueberzeile: kurz.optional(),
  titel: kurz,
  text: lang.optional(),
  hinweis: kurz.optional(),
  liste: z.array(kurz).min(1).max(20).optional(),
  fakten: z.array(Fakt).min(1).max(20).optional(),
  /** Blöcke anderer Module in diesem Schritt (z. B. Kaufen-Knopf), höchstens 5. */
  bloecke: z.array(FremderBlock).max(5).optional(),
}).strict();

/** Scroll-Story vor einer 3D-Szene (S2 story.ts). Die Szene selbst ist Code des Mandanten, hier nur ihr Name. */
export const Buehne3dBlock = z.object({
  szene: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/, "Szenenname a-z 0-9 -"),
  /** Beschreibung der Szene für Screenreader (aria-label). */
  label: kurz,
  schritte: z.array(Schritt).min(1).max(20),
}).strict();

/**
 * Fester Kopf mit Fotos (S1 `page.stage` + erster Schritt, Port von skeletons/s2-product/web/src/hero.ts):
 * Bilder wechseln von selbst, `deko` ist ein kleines Zierbild (Logo). Ohne JS bleibt das erste Bild stehen.
 */
export const FotobuehneBlock = z.object({
  bilder: z.array(Bild).min(1).max(10),
  ueberzeile: kurz.optional(),
  titel: kurz,
  text: lang.optional(),
  hinweis: kurz.optional(),
  deko: Bild.optional(),
}).strict();

export const BLOCK_SCHEMAS = {
  "inhalte.text": TextBlock,
  "inhalte.bild": BildBlock,
  "inhalte.galerie": GalerieBlock,
  "inhalte.speisekarte": SpeisekarteBlock,
  "inhalte.buehne3d": Buehne3dBlock,
  "inhalte.fakten": FaktenBlock,
  "inhalte.fotobuehne": FotobuehneBlock,
} as const;

export type BlockTyp = keyof typeof BLOCK_SCHEMAS;
export const BLOCK_TYPEN = Object.keys(BLOCK_SCHEMAS) as BlockTyp[];

export type Block = { [T in BlockTyp]: { typ: T; daten: z.output<(typeof BLOCK_SCHEMAS)[T]>; anker?: string } }[BlockTyp];

const Huelle = z.object({ typ: z.string(), daten: z.unknown(), anker: z.string().regex(ANKER, "Anker: a-z 0-9 -, mit Buchstaben beginnend, höchstens 41 Zeichen").optional() }).strict();

/**
 * Prüft `{ typ, daten }` gegen das Schema des Typs. Unbekannter oder nicht erlaubter Typ = Fehler mit Pfad `typ`,
 * Fehler in den Daten mit Pfad `daten.…`. Eigene Prüfung statt z.discriminatedUnion, damit die Fehler beim Typ bleiben.
 */
export function bloeckeSchema(erlaubt: readonly BlockTyp[] = BLOCK_TYPEN, fremde: readonly string[] = []) {
  const block = Huelle.transform((v, ctx): Block => {
    // Fremder Typ: nur die Hülle hier, die Daten prüft das andere Modul (async, `pruefeFremde` in index.ts).
    if (fremde.includes(v.typ)) return { typ: v.typ, daten: v.daten, ...(v.anker ? { anker: v.anker } : {}) } as unknown as Block;
    if (!(erlaubt as readonly string[]).includes(v.typ)) {
      ctx.addIssue({ code: "custom", path: ["typ"], message: `Block-Typ ${JSON.stringify(v.typ)} unbekannt oder nicht erlaubt (erlaubt: ${erlaubt.join(", ")})` });
      return z.NEVER;
    }
    const r = BLOCK_SCHEMAS[v.typ as BlockTyp].safeParse(v.daten);
    if (!r.success) {
      for (const i of r.error.issues) ctx.addIssue({ code: "custom", message: i.message, path: ["daten", ...(i.path as (string | number)[])] });
      return z.NEVER;
    }
    return { typ: v.typ, daten: r.data, ...(v.anker ? { anker: v.anker } : {}) } as Block;
  });
  return z.array(block).max(100).superRefine((liste, ctx) => {
    const gesehen = new Set<string>();
    liste.forEach((b, i) => {
      if (!b.anker) return;
      if (gesehen.has(b.anker)) ctx.addIssue({ code: "custom", path: [i, "anker"], message: `Anker '${b.anker}' kommt auf der Seite doppelt vor` });
      gesehen.add(b.anker);
    });
  });
}
