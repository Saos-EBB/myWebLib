import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import type { PoolClient } from "pg";
import { CSV_MAX_ZEILEN, leseCsv, preisZuCent, prozent, wahrheit } from "./csv";
import { listeHtml, produktHtml, type BildSsr, type SeitenOptionen } from "./ssr";

/**
 * Modul `katalog` (Handoff docs/kernel/module/katalog.md): Produkte, Varianten, Bilder, Preise, CSV-Import.
 * Herkunft: Zuschnitt des S3-Shops (skeletons/s3-shop/backend/src/modules/core/shop: Liste/Filter, Varianten, Bilder, CSV),
 * eigener Code. Preise in Cent, der Preis kommt immer aus der DB (Port `preis`), nie vom Client.
 * Bilder nur als Medien-ID: das Modul `medien` wird nie abgefragt, es sendet Snapshots per Event (wie `profil`).
 */

export const BEARBEITEN = "katalog.bearbeiten";
export const MAX_VARIANTEN = 30;
export const MAX_BILDER = 8;

const Waehrung = z.string().regex(/^[A-Z]{3}$/, "ISO-Code mit drei Großbuchstaben");
const Satz = z.number().min(0).max(100).refine((n) => Math.round(n * 100) / 100 === n, "höchstens 2 Nachkommastellen");

const Pfad = z.string().regex(/^\/[A-Za-z0-9\/_.{}-]{0,200}$/, "Pfad wie /warenkorb");
const Kurz = (max: number) => z.string().trim().min(1).max(max);
/** Platzhalter `{id}` und `{slug}` sind erlaubt, andere geschweifte Klammern nicht. */
const VerweisPfad = Pfad.refine((p) => !/[{}]/.test(p.replace(/\{(id|slug)\}/g, "")), "nur {id} und {slug} als Platzhalter");
/**
 * Darstellung der serverseitigen Produktseiten (U-s3, allgemein): nur Anzeige, keine Rechte, Events oder Ports.
 *  - `warenkorbPfad`: Seite, die `?hinzu=<produktId>[.<variantenId>]` annimmt; dann zeigt die Produktseite ein Formular (GET, ohne JavaScript).
 *  - `verweise`: Links unter dem Produkt, `{id}` und `{slug}` werden ersetzt (z. B. auf die Bewertungen).
 *  - `rahmen`: Kopf (Name, Logo, Menü) und Fuß der Seiten, gleiche Form wie `inhalte.rahmen`; ohne: schlichte Seite.
 */
export const Produktseite = z.object({
  warenkorbPfad: Pfad.refine((p) => !p.includes("{"), "kein Platzhalter").optional(),
  verweise: z.array(z.object({ text: Kurz(60), pfad: VerweisPfad }).strict()).max(5).optional(),
  rahmen: z.object({
    name: Kurz(80),
    logo: Pfad.optional(),
    navigation: z.array(z.object({ label: Kurz(40), pfad: Pfad }).strict()).max(10).default([]),
    fusszeile: Kurz(300).optional(),
    /** Weitere Links im Fuß neben Impressum und Datenschutz (AGB, Versand …). */
    fusslinks: z.array(z.object({ label: Kurz(40), pfad: Pfad }).strict()).max(6).optional(),
  }).strict().optional(),
}).strict();
export type ProduktseiteT = z.output<typeof Produktseite>;

/** Alles, was nur Saos oder der Mandant festlegt, ist ohne Standard (`null`): Lesen geht, Schreiben nicht, bis es gesetzt ist. */
export const KatalogConfig = z.object({
  waehrung: Waehrung.nullable().default(null),
  steuersaetze: z.array(Satz).min(1).refine((a) => new Set(a).size === a.length, "Steuersätze doppelt").nullable().default(null),
  /** Meldet `katalog.bestand_niedrig`, wenn der Bestand diesen Wert erreicht oder unterschreitet. null = nie. */
  bestandswarnungAb: z.number().int().min(0).nullable().default(null),
  produktseite: Produktseite.nullable().default(null),
  /**
   * Kleinunternehmerregelung (U-s3b, z. B. § 19 UStG): Text gesetzt = keine Umsatzsteuer, jedes Produkt hat Satz 0, `steuersaetze` wird nicht gebraucht
   * (leer lassen oder `[0]`). Der Text steht auf den Produktseiten. Leer (Standard) = Option aus.
   */
  kleinunternehmerHinweis: z.string().trim().max(300).default(""),
}).strict().refine((c) => !c.kleinunternehmerHinweis || c.steuersaetze === null || (c.steuersaetze.length === 1 && c.steuersaetze[0] === 0),
  { message: "Kleinunternehmer: steuersaetze leer lassen (oder [0])", path: ["steuersaetze"] });
export type KatalogConfig = z.output<typeof KatalogConfig>;
type Ctx = ModulKontext<KatalogConfig>;

const Uuid = z.uuid();
const Text = (min: number, max: number, was: string) => z.string().trim().min(min, `${was}: mindestens ${min} Zeichen`).max(max, `${was}: höchstens ${max} Zeichen`);
const Sku = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,39}$/, "sku: 1–40 Zeichen aus Buchstaben, Ziffern und . _ / -");
const Slug = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "slug: a-z, 0-9 und -, höchstens 80 Zeichen");
const Kategorie = z.string().trim().toLowerCase().min(1, "kategorie fehlt").max(40, "kategorie: höchstens 40 Zeichen");
const Cent = z.number().int("preisCent: ganze Cent").min(1, "preisCent: mindestens 1").max(100_000_000, "preisCent: zu groß");
const Bestand = z.number().int("bestand: ganze Zahl").min(0, "bestand: nicht negativ").max(10_000_000, "bestand: zu groß");

const OptionsWert = z.object({
  wert: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/, "wert: 1–31 Zeichen aus Buchstaben, Ziffern und . _ -"),
  label: Text(1, 40, "label"),
  farbe: z.string().regex(/^#[0-9a-fA-F]{6}$/, "farbe: Hex wie #1a2b3c").optional(),
}).strict();
export const Option = z.object({
  schluessel: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/, "schluessel: a-z, 0-9 und -, beginnt mit Buchstabe"),
  label: Text(1, 40, "label"),
  werte: z.array(OptionsWert).min(1, "werte: mindestens 1").max(12, "werte: höchstens 12"),
}).strict().refine((o) => new Set(o.werte.map((w) => w.wert)).size === o.werte.length, "werte: wert doppelt");
export const Optionen = z.array(Option).max(5, "optionen: höchstens 5")
  .refine((a) => new Set(a.map((o) => o.schluessel)).size === a.length, "optionen: schluessel doppelt");
export type OptionenT = z.output<typeof Optionen>;
const Pfand = z.number().int("pfandCent: ganze Cent").min(1, "pfandCent: mindestens 1").max(100_000_000, "pfandCent: zu groß");
const Fertigung = z.number().int("fertigungTage: ganze Tage").min(1, "fertigungTage: mindestens 1").max(365, "fertigungTage: höchstens 365");
const Merkmale = z.record(z.string().max(31), z.string().max(31)).refine((r) => Object.keys(r).length <= 5, "merkmale: höchstens 5");

const Basis = z.object({
  titel: Text(2, 120, "titel"),
  beschreibung: Text(0, 20_000, "beschreibung").default(""),
  kategorie: Kategorie,
  preisCent: Cent,
  /** Pflicht, außer die Kleinunternehmer-Option ist an (dann fehlt er oder ist 0); geprüft in `steuersatzFuer`. */
  steuersatz: Satz.optional(),
});
/** Anlegen (POST) und eine CSV-Zeile: dasselbe Schema. */
export const ProduktNeu = Basis.extend({ sku: Sku, slug: Slug.optional(), bestand: Bestand.nullable().default(null), aktiv: z.boolean().default(true) }).strict();
/** Nur über die API/Admin (nicht in der CSV): Optionen und Pfand. Beim Ersetzen bedeutet „fehlt“: unverändert, `pfandCent: null`: entfernen. */
export const ProduktAnlegen = ProduktNeu.extend({ optionen: Optionen.default([]), pfandCent: Pfand.nullable().default(null), fertigungTage: Fertigung.nullable().default(null) }).strict();
/** Ersetzen (PUT): `bestand` und `aktiv` ausdrücklich, damit ein fehlendes Feld nichts stillschweigend zurücksetzt. */
export const ProduktErsetzen = Basis.extend({ slug: Slug.optional(), bestand: Bestand.nullable(), aktiv: z.boolean(), optionen: Optionen.optional(), pfandCent: Pfand.nullable().optional(), fertigungTage: Fertigung.nullable().optional() }).strict();
export const VarianteBody = z.object({
  label: Text(1, 60, "label"),
  sku: Sku.nullable().default(null),
  merkmale: Merkmale.default({}),
  aufpreisCent: z.number().int().min(0, "aufpreisCent: nicht negativ").max(100_000_000),
  bestand: Bestand.nullable().default(null),
  aktiv: z.boolean().default(true),
}).strict();

const SORTIERUNG = ["neu", "preis_auf", "preis_ab"] as const;
const ListeQuery = z.object({
  kategorie: Kategorie.optional(),
  q: z.string().trim().min(2).max(100).optional(),
  sortierung: z.enum(SORTIERUNG).default("neu"),
  limit: z.coerce.number().int().min(1).max(50).default(24),
  nach: z.string().max(300).optional(),
}).strict();
type ListeQuery = z.output<typeof ListeQuery>;

const ZEIT = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:?\d\d)?$/;
const Cursor = z.object({ s: z.enum(SORTIERUNG), w: z.union([z.string().regex(ZEIT), z.number().int().min(0).max(1_000_000_000)]), id: Uuid }).strict();

function cursorLesen(roh: string, sortierung: string): z.output<typeof Cursor> {
  try {
    const c = Cursor.parse(JSON.parse(Buffer.from(roh, "base64url").toString("utf8")));
    if (c.s !== sortierung || (c.s === "neu") !== (typeof c.w === "string")) throw new Error("passt nicht");
    return c;
  } catch {
    throw new HttpFehler("ungueltig", "Cursor ungültig");
  }
}
const cursorBauen = (s: string, w: string | number, id: string) => Buffer.from(JSON.stringify({ s, w, id })).toString("base64url");

/** `%`, `_` und `\` im Suchtext wörtlich nehmen (ILIKE … ESCAPE '\'). */
export const likeMuster = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

const ProduktGeaendert = z.object({ id: Uuid, slug: z.string(), titel: z.string(), text: z.string(), pfad: z.string(), aktiv: z.boolean() }).strict();
const BestandNiedrig = z.object({ produktId: Uuid, variantenId: Uuid.nullable(), bestand: z.number().int(), schwelle: z.number().int() }).strict();

/** Schema, das `bestellung` senden muss (docs/kernel/verbindungen.md). Unbekannte Felder werden ignoriert. */
export const BestellungAufgegeben = z.object({
  id: Uuid,
  positionen: z.array(z.object({ produktId: Uuid, variantenId: Uuid.nullable().default(null), menge: z.number().int().min(1).max(100_000) })).min(1).max(500),
});

/** Port `preis`: eine Abfrage für den ganzen Warenkorb. `.strict()`: ein mitgeschickter Preis ist ein Fehler. */
export const PreisEin = z.object({
  positionen: z.array(z.object({ produktId: Uuid, variantenId: Uuid.nullable() }).strict()).min(1).max(100),
}).strict();
export const PreisAus = z.object({
  waehrung: Waehrung,
  positionen: z.array(z.object({
    produktId: Uuid, variantenId: Uuid.nullable(), sku: z.string(), titel: z.string(), variantenLabel: z.string().nullable(),
    preisCent: z.number().int(), steuersatz: z.number(), bestand: z.number().int().nullable(), lieferbar: z.boolean(),
    /** Pfand je Stück (U-s2, additiv), null = kein Pfand. */
    pfandCent: z.number().int().nullable(),
  })),
});

/** Eine Position ist nicht kaufbar. Meldung ohne Daten, nur der Index (aufrufendes Modul erkennt `code`). */
export class NichtVerfuegbar extends Error {
  override name = "KatalogNichtVerfuegbar";
  readonly code = "katalog.nicht_verfuegbar";
  constructor(readonly index: number) {
    super(`katalog.nicht_verfuegbar (Position ${index})`);
  }
}

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("katalog braucht eine Datenbank");
  return ctx.db;
}

function eingerichtet(ctx: Ctx): { waehrung: string; steuersaetze: number[] } {
  const { waehrung, steuersaetze } = ctx.config;
  if (waehrung === null || (steuersaetze === null && !ctx.config.kleinunternehmerHinweis)) {
    throw new HttpFehler("konflikt", "Katalog nicht eingerichtet: waehrung und steuersaetze fehlen in der Config", { grund: "nicht_eingerichtet" });
  }
  return { waehrung, steuersaetze: ctx.config.kleinunternehmerHinweis ? [0] : steuersaetze! };
}

/** Der gültige Satz zum Speichern: Kleinunternehmer immer 0 (ein anderer → 400), sonst Pflicht und aus `steuersaetze`. */
function steuersatzFuer(ctx: Ctx, satz: number | undefined): number {
  const { steuersaetze } = eingerichtet(ctx);
  if (satz === undefined) {
    if (ctx.config.kleinunternehmerHinweis) return 0;
    throw new HttpFehler("ungueltig", "steuersatz fehlt");
  }
  if (!steuersaetze.includes(satz)) throw new HttpFehler("ungueltig", `steuersatz ${satz} steht nicht in der Config`);
  return satz;
}

/** Doppelte SKU/Slug/Label (Unique-Verletzung) → 409. Außerhalb der tx aufrufen: sie ist da schon zurückgerollt. */
async function mitKonflikt<T>(f: () => Promise<T>, was = "SKU, Slug oder Label gibt es schon"): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new HttpFehler("konflikt", was);
    throw e;
  }
}

export const slugAus = (sku: string) => sku.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");

interface ProduktZeile {
  id: string; slug: string; sku: string; titel: string; beschreibung: string; kategorie: string;
  preis_cent: number; steuersatz: number; bestand: number | null; aktiv: boolean; optionen: OptionenT; pfand_cent: number | null; fertigung_tage: number | null;
  erstellt_text: string; geaendert: Date;
  v_anzahl: number; v_min: number | null; v_max: number | null; v_labels: string[] | null; v_lieferbar: boolean | null;
  bild_id: string | null; bild_varianten: string[] | null;
}

const bildVon = (id: string | null, namen: string[] | null): BildSsr | null =>
  id && namen ? { id, varianten: Object.fromEntries(namen.map((n) => [n, `/medien/${id}/${n}`])) } : null;

const lieferbar = (bestand: number | null) => bestand === null || bestand > 0;

/** Produkt mit Varianten-Kennzahlen und erstem sichtbaren Bild. Alias `p`. */
const LISTE_SELECT = `SELECT p.id, p.slug, p.sku, p.titel, p.beschreibung, p.kategorie, p.preis_cent, p.steuersatz::float8 AS steuersatz,
       p.bestand, p.aktiv, p.optionen, p.pfand_cent, p.fertigung_tage, p.erstellt::text AS erstellt_text, p.geaendert,
       v.n AS v_anzahl, v.vmin AS v_min, v.vmax AS v_max, v.labels AS v_labels, v.lief AS v_lieferbar,
       b.medien_id AS bild_id, b.varianten AS bild_varianten
  FROM produkte p
  LEFT JOIN LATERAL (SELECT count(*)::int AS n, min(x.aufpreis_cent) AS vmin, max(x.aufpreis_cent) AS vmax,
                            array_agg(x.label ORDER BY x.position, x.label) AS labels, bool_or(x.bestand IS NULL OR x.bestand > 0) AS lief
                       FROM varianten x WHERE x.produkt_id = p.id AND x.aktiv) v ON true
  LEFT JOIN LATERAL (SELECT pb.medien_id, m.varianten FROM produktbilder pb JOIN medien m ON m.id = pb.medien_id
                      WHERE pb.produkt_id = p.id AND pb.wartet_fuer IS NULL ORDER BY pb.position LIMIT 1) b ON true`;

function listenEintrag(ctx: Ctx, r: ProduktZeile, admin: boolean) {
  const hat = r.v_anzahl > 0;
  return {
    id: r.id, slug: r.slug, titel: r.titel, kategorie: r.kategorie,
    preisCent: r.preis_cent,
    preisMinCent: r.preis_cent + (hat ? r.v_min! : 0),
    preisMaxCent: r.preis_cent + (hat ? r.v_max! : 0),
    waehrung: ctx.config.waehrung,
    lieferbar: r.aktiv && (hat ? r.v_lieferbar === true : lieferbar(r.bestand)),
    bild: bildVon(r.bild_id, r.bild_varianten),
    variantenLabels: r.v_labels ?? [],
    ...(admin ? { sku: r.sku, aktiv: r.aktiv, bestand: r.bestand } : {}),
  };
}

async function liste(ctx: Ctx, c: PoolClient, q: ListeQuery, admin: boolean) {
  const werte: unknown[] = [];
  const wo: string[] = [];
  const param = (w: unknown) => `$${werte.push(w)}`;
  if (!admin) wo.push("p.aktiv");
  if (q.kategorie) wo.push(`p.kategorie = ${param(q.kategorie)}`);
  if (q.q) {
    const n = param(likeMuster(q.q));
    wo.push(admin ? `(p.titel ILIKE ${n} ESCAPE '\\' OR p.sku ILIKE ${n} ESCAPE '\\')` : `p.titel ILIKE ${n} ESCAPE '\\'`);
  }
  const preis = q.sortierung !== "neu";
  const richtung = q.sortierung === "preis_auf" ? "ASC" : "DESC";
  if (q.nach) {
    const k = cursorLesen(q.nach, q.sortierung);
    const w = param(k.w);
    const id = param(k.id);
    wo.push(preis ? `(p.preis_cent, p.id) ${richtung === "ASC" ? ">" : "<"} (${w}::int, ${id}::uuid)` : `(p.erstellt, p.id) < (${w}::timestamptz, ${id}::uuid)`);
  }
  const ordnung = preis ? `p.preis_cent ${richtung}, p.id ${richtung}` : "p.erstellt DESC, p.id DESC";
  const { rows } = await c.query<ProduktZeile>(
    `${LISTE_SELECT}${wo.length ? ` WHERE ${wo.join(" AND ")}` : ""} ORDER BY ${ordnung} LIMIT ${param(q.limit + 1)}`, werte);
  const seite = rows.slice(0, q.limit);
  const letzte = seite[seite.length - 1];
  const weiter = rows.length > q.limit && letzte ? cursorBauen(q.sortierung, preis ? letzte.preis_cent : letzte.erstellt_text, letzte.id) : null;
  return { produkte: seite.map((r) => listenEintrag(ctx, r, admin)), weiter };
}

interface VarianteZeile { id: string; sku: string | null; label: string; aufpreis_cent: number; bestand: number | null; position: number; aktiv: boolean; merkmale: Record<string, string> }

const varianteAus = (v: VarianteZeile, basis: number, admin: boolean) => ({
  id: v.id, sku: v.sku, label: v.label, merkmale: v.merkmale, aufpreisCent: v.aufpreis_cent, preisCent: basis + v.aufpreis_cent, lieferbar: lieferbar(v.bestand),
  ...(admin ? { bestand: v.bestand, position: v.position, aktiv: v.aktiv } : {}),
});

async function detail(ctx: Ctx, c: PoolClient, wo: "slug" | "id", wert: string, admin: boolean) {
  const { rows } = await c.query<ProduktZeile>(`${LISTE_SELECT} WHERE p.${wo} = $1${admin ? "" : " AND p.aktiv"}`, [wert]);
  const p = rows[0];
  if (!p) throw new HttpFehler("nicht_gefunden", "Produkt nicht gefunden");
  const { rows: vs } = await c.query<VarianteZeile>(
    `SELECT id, sku, label, merkmale, aufpreis_cent, bestand, position, aktiv FROM varianten WHERE produkt_id = $1${admin ? "" : " AND aktiv"} ORDER BY position, label`, [p.id]);
  const { rows: bs } = await c.query<{ medien_id: string; varianten: string[] | null; wartet: boolean }>(
    `SELECT pb.medien_id, m.varianten, pb.wartet_fuer IS NOT NULL AS wartet FROM produktbilder pb LEFT JOIN medien m ON m.id = pb.medien_id
      WHERE pb.produkt_id = $1${admin ? "" : " AND pb.wartet_fuer IS NULL"} ORDER BY pb.position`, [p.id]);
  const kopf = listenEintrag(ctx, p, admin);
  return {
    ...kopf,
    beschreibung: p.beschreibung, steuersatz: ctx.config.kleinunternehmerHinweis ? 0 : p.steuersatz, optionen: p.optionen, pfandCent: p.pfand_cent, fertigungTage: p.fertigung_tage,
    ...(admin ? { geaendert: p.geaendert } : { sku: p.sku }),
    varianten: vs.map((v) => varianteAus(v, p.preis_cent, admin)),
    bilder: bs.map((b) => ({ id: b.medien_id, varianten: bildVon(b.medien_id, b.varianten)?.varianten ?? {}, ...(admin ? { wartet: b.wartet } : {}) })),
  };
}

/** `katalog.produkt_geaendert` in der tx der Änderung (kein Event, wenn sie zurückgerollt wird). */
async function meldeProdukt(ctx: Ctx, c: PoolClient, id: string): Promise<void> {
  const { rows } = await c.query<{ id: string; slug: string; titel: string; kategorie: string; beschreibung: string; aktiv: boolean }>(
    "SELECT id, slug, titel, kategorie, beschreibung, aktiv FROM produkte WHERE id = $1", [id]);
  const p = rows[0]!;
  await ctx.events.senden(c, "katalog.produkt_geaendert", {
    id: p.id, slug: p.slug, titel: p.titel, text: `${p.kategorie} ${p.beschreibung}`.trim().slice(0, 5000), pfad: `/katalog/${p.slug}`, aktiv: p.aktiv,
  });
}

/** Passen die Merkmale zu den Optionen? Jede Option genau einmal mit vorhandenem Wert, nichts darüber hinaus. Gibt die Fehlermeldung oder null. */
export function merkmaleFehler(optionen: OptionenT, merkmale: Record<string, string>): string | null {
  const bekannt = new Set(optionen.map((o) => o.schluessel));
  for (const k of Object.keys(merkmale)) if (!bekannt.has(k)) return `merkmale: unbekannte Option '${k}'`;
  for (const o of optionen) {
    const w = merkmale[o.schluessel];
    if (w === undefined) return `merkmale: Option '${o.schluessel}' fehlt`;
    if (!o.werte.some((x) => x.wert === w)) return `merkmale: '${w}' ist kein Wert der Option '${o.schluessel}'`;
  }
  return null;
}

async function optionenLesen(c: PoolClient, id: string): Promise<OptionenT> {
  const { rows } = await c.query<{ optionen: OptionenT }>("SELECT optionen FROM produkte WHERE id = $1", [id]);
  return rows[0]!.optionen;
}

/** Fertigungszeit gibt es nur bei unbegrenztem Bestand (sonst widersprechen sich „lieferbar“ und „wird gefertigt“). In der tx aufrufen. */
async function fertigungPruefen(c: PoolClient, id: string): Promise<void> {
  const { rowCount } = await c.query("SELECT 1 FROM produkte WHERE id = $1 AND fertigung_tage IS NOT NULL AND bestand IS NOT NULL", [id]);
  if (rowCount) throw new HttpFehler("ungueltig", "fertigungTage geht nur bei unbegrenztem Bestand (bestand: null)");
}

/** Zeile des Produkts sperren (serialisiert Varianten- und Bilderänderungen). 404, wenn es fehlt. */
async function sperre(c: PoolClient, id: string): Promise<void> {
  const { rowCount } = await c.query("SELECT 1 FROM produkte WHERE id = $1 FOR UPDATE", [id]);
  if (!rowCount) throw new HttpFehler("nicht_gefunden", "Produkt nicht gefunden");
}

const idAus = (params: Readonly<Record<string, string>>, name = "id") => {
  const r = Uuid.safeParse(params[name]);
  if (!r.success) throw new HttpFehler("nicht_gefunden", "Nicht gefunden");
  return r.data;
};

async function variantenListe(c: PoolClient, produktId: string) {
  const { rows } = await c.query<VarianteZeile & { preis_cent: number }>(
    `SELECT v.id, v.sku, v.label, v.merkmale, v.aufpreis_cent, v.bestand, v.position, v.aktiv, p.preis_cent
       FROM varianten v JOIN produkte p ON p.id = v.produkt_id WHERE v.produkt_id = $1 ORDER BY v.position, v.label`, [produktId]);
  return rows.map((v) => varianteAus(v, v.preis_cent, true));
}

// --- CSV-Import ------------------------------------------------------------------------------------------------

export interface CsvFehler { zeile: number; meldung: string }
const PFLICHT = ["sku", "titel", "kategorie", "preis", "steuersatz"] as const;
const OPTIONAL = ["slug", "beschreibung", "bestand", "aktiv"] as const;
type Spalte = (typeof PFLICHT)[number] | (typeof OPTIONAL)[number];
const BEKANNT = new Set<string>([...PFLICHT, ...OPTIONAL]);

interface Zeile { zeile: number; w: z.output<typeof ProduktNeu> }

/** Text → geprüfte Zeilen oder Fehlerliste mit Zeilennummern (Kopfzeile = 1). Liest nur, schreibt nichts. */
export function pruefeCsv(text: string, steuersaetze: readonly number[], opt: { steuersatzPflicht?: boolean } = {}): { zeilen: Zeile[]; spalten: Spalte[]; fehler: CsvFehler[] } {
  const roh = leseCsv(text);
  const leer = { zeilen: [], spalten: [] as Spalte[] };
  if (roh.length === 0) return { ...leer, fehler: [{ zeile: 1, meldung: "Datei ist leer" }] };
  const kopf = roh[0]!.felder.map((h) => h.trim().toLowerCase());
  const vorhanden = kopf.filter((h) => h !== "");
  const pflicht = opt.steuersatzPflicht === false ? PFLICHT.filter((s) => s !== "steuersatz") : PFLICHT;
  const fehlt = pflicht.filter((s) => !vorhanden.includes(s));
  if (fehlt.length) return { ...leer, fehler: [{ zeile: 1, meldung: `Spalten fehlen: ${fehlt.join(", ")}` }] };
  const unbekannt = vorhanden.filter((h) => !BEKANNT.has(h));
  if (unbekannt.length) return { ...leer, fehler: [{ zeile: 1, meldung: `Unbekannte Spalten: ${unbekannt.join(", ")}` }] };
  if (new Set(vorhanden).size !== vorhanden.length) return { ...leer, fehler: [{ zeile: 1, meldung: "Spalte doppelt in der Kopfzeile" }] };
  if (roh.length - 1 > CSV_MAX_ZEILEN) return { ...leer, fehler: [{ zeile: 1, meldung: `Höchstens ${CSV_MAX_ZEILEN} Zeilen pro Import` }] };
  const spalten = vorhanden as Spalte[];

  const zeilen: Zeile[] = [];
  const fehler: CsvFehler[] = [];
  const skus = new Map<string, number>();
  const slugs = new Map<string, number>();
  for (const { zeile, felder } of roh.slice(1)) {
    const hol = (s: Spalte) => (felder[kopf.indexOf(s)] ?? "").trim();
    const melde = (meldung: string) => { fehler.push({ zeile, meldung }); };
    if (felder.length > kopf.length && felder.slice(kopf.length).some((f) => f.trim())) { melde("Mehr Felder als Spalten, Trennzeichen im Text in Anführungszeichen setzen"); continue; }
    // SKU und Slug zuerst merken: auch eine Zeile mit anderem Fehler belegt sie (sonst bliebe ein Duplikat unentdeckt).
    const skuZeile = hol("sku");
    const frueher = skus.get(skuZeile);
    if (skuZeile && frueher) { melde(`SKU ${skuZeile} steht schon in Zeile ${frueher}`); continue; }
    if (skuZeile) skus.set(skuZeile, zeile);
    const preis = preisZuCent(hol("preis"));
    if (preis === null) { melde(`Preis „${hol("preis")}“ ist keine eindeutige Zahl`); continue; }
    // Kleinunternehmer (Spalte nicht Pflicht): fehlende oder leere Spalte = Satz 0.
    const satz = opt.steuersatzPflicht === false && hol("steuersatz") === "" ? 0 : prozent(hol("steuersatz"));
    if (satz === null) { melde(`Steuersatz „${hol("steuersatz")}“ ist keine Zahl`); continue; }
    const bestandRoh = spalten.includes("bestand") ? hol("bestand") : "";
    if (bestandRoh !== "" && !/^\d{1,8}$/.test(bestandRoh)) { melde(`Bestand „${bestandRoh}“ ist keine ganze Zahl`); continue; }
    const aktivRoh = spalten.includes("aktiv") ? hol("aktiv") : "";
    const aktiv = aktivRoh === "" ? undefined : wahrheit(aktivRoh);
    if (aktivRoh !== "" && aktiv === undefined) { melde(`aktiv „${aktivRoh}“: ja/nein erwartet`); continue; }
    const r = ProduktNeu.safeParse({
      sku: hol("sku"), titel: hol("titel"), kategorie: hol("kategorie"), preisCent: preis, steuersatz: satz,
      ...(hol("slug") ? { slug: hol("slug") } : {}),
      ...(spalten.includes("beschreibung") ? { beschreibung: hol("beschreibung") } : {}),
      ...(bestandRoh !== "" ? { bestand: Number(bestandRoh) } : {}),
      ...(aktiv !== undefined ? { aktiv } : {}),
    });
    if (!r.success) { melde(r.error.issues.map((i) => i.message).join("; ")); continue; }
    if (!steuersaetze.includes(r.data.steuersatz ?? 0)) { melde(`Steuersatz ${r.data.steuersatz} steht nicht in der Config`); continue; }
    const slug = r.data.slug ?? slugAus(r.data.sku);
    if (!slug) { melde("Aus der SKU lässt sich kein Slug bilden, Spalte slug füllen"); continue; }
    const slugZeile = slugs.get(slug);
    if (slugZeile) { melde(`Slug ${slug} steht schon in Zeile ${slugZeile}`); continue; }
    slugs.set(slug, zeile);
    zeilen.push({ zeile, w: { ...r.data, slug } });
  }
  return { zeilen, spalten, fehler };
}

async function importiere(ctx: Ctx, c: PoolClient, nutzerId: string, text: string, schreiben: boolean) {
  const { steuersaetze } = eingerichtet(ctx);
  const p = pruefeCsv(text, steuersaetze, { steuersatzPflicht: !ctx.config.kleinunternehmerHinweis });
  const fehler = [...p.fehler];
  if (!fehler.length) {
    // Slug darf nicht einem anderen Produkt (anderer SKU) gehören; Fehler mit Zeilennummer statt DB-Fehler.
    const { rows } = await c.query<{ slug: string; sku: string }>("SELECT slug, sku FROM produkte WHERE slug = ANY($1::text[])", [p.zeilen.map((z) => z.w.slug)]);
    const besitzer = new Map(rows.map((r) => [r.slug, r.sku]));
    for (const z of p.zeilen) {
      const sku = besitzer.get(z.w.slug!);
      if (sku !== undefined && sku !== z.w.sku) fehler.push({ zeile: z.zeile, meldung: `Slug ${z.w.slug} gehört schon dem Produkt ${sku}` });
    }
  }
  if (fehler.length) throw new HttpFehler("ungueltig", "CSV fehlerhaft, nichts importiert", fehler.sort((a, b) => a.zeile - b.zeile).map((f) => ({ zeile: f.zeile, meldung: f.meldung })));

  const { rows: vorhanden } = await c.query<{ sku: string }>("SELECT sku FROM produkte WHERE sku = ANY($1::text[])", [p.zeilen.map((z) => z.w.sku)]);
  const bekannt = new Set(vorhanden.map((r) => r.sku));
  const aktualisiert = p.zeilen.filter((z) => bekannt.has(z.w.sku)).length;
  const bilanz = { neu: p.zeilen.length - aktualisiert, aktualisiert, geschrieben: schreiben };
  if (!schreiben) return bilanz;

  // Beim Aktualisieren nur die Spalten der Kopfzeile; Pflichtspalten sind immer dabei.
  const setzen = ["titel = EXCLUDED.titel", "kategorie = EXCLUDED.kategorie", "preis_cent = EXCLUDED.preis_cent", "steuersatz = EXCLUDED.steuersatz", "geaendert = now()"];
  if (p.spalten.includes("slug")) setzen.push("slug = EXCLUDED.slug");
  if (p.spalten.includes("beschreibung")) setzen.push("beschreibung = EXCLUDED.beschreibung");
  if (p.spalten.includes("bestand")) setzen.push("bestand = EXCLUDED.bestand");
  if (p.spalten.includes("aktiv")) setzen.push("aktiv = EXCLUDED.aktiv");
  const ids: string[] = [];
  for (const { w } of p.zeilen) {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO produkte (slug, sku, titel, beschreibung, kategorie, preis_cent, steuersatz, bestand, aktiv)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (sku) DO UPDATE SET ${setzen.join(", ")} RETURNING id`,
      [w.slug, w.sku, w.titel, w.beschreibung, w.kategorie, w.preisCent, w.steuersatz ?? 0, w.bestand, w.aktiv]);
    ids.push(rows[0]!.id);
  }
  for (const id of ids) await meldeProdukt(ctx, c, id);
  await ctx.audit.log(c, { aktion: "import", ziel: nutzerId, details: { neu: bilanz.neu, aktualisiert: bilanz.aktualisiert } });
  return bilanz;
}

// --- Bestand (bestellung.aufgegeben) ---------------------------------------------------------------------------

/** Bucht den Bestand einer Bestellung genau einmal ab. Nur Zeilen mit Bestand, nie unter 0. */
async function bucheBestand(ctx: Ctx, d: z.output<typeof BestellungAufgegeben>): Promise<void> {
  const summe = new Map<string, { produktId: string; variantenId: string | null; menge: number }>();
  for (const p of d.positionen) {
    const k = `${p.produktId}/${p.variantenId ?? ""}`;
    const e = summe.get(k);
    if (e) e.menge += p.menge; else summe.set(k, { produktId: p.produktId, variantenId: p.variantenId, menge: p.menge });
  }
  // Feste Reihenfolge, damit zwei gleichzeitige Bestellungen sich nicht gegenseitig sperren.
  const zeilen = [...summe.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
  await db(ctx).tx(null, async (c) => {
    const neu = await c.query("INSERT INTO bestand_buchungen (bestellung_id) VALUES ($1) ON CONFLICT DO NOTHING", [d.id]);
    if (!neu.rowCount) return;
    for (const z of zeilen) {
      const tabelle = z.variantenId ? "varianten" : "produkte";
      const { rows } = await c.query<{ bestand: number | null }>(
        z.variantenId
          ? "SELECT bestand FROM varianten WHERE id = $1 AND produkt_id = $2 FOR UPDATE"
          : "SELECT bestand FROM produkte WHERE id = $1 FOR UPDATE",
        z.variantenId ? [z.variantenId, z.produktId] : [z.produktId]);
      const alt = rows[0]?.bestand;
      if (alt === undefined || alt === null) continue;
      const rest = Math.max(alt - z.menge, 0);
      if (z.menge > alt) ctx.log("warn", "Überverkauf: Bestand reicht nicht", { produktId: z.produktId, variantenId: z.variantenId });
      await c.query(`UPDATE ${tabelle} SET bestand = $2 WHERE id = $1`, [z.variantenId ?? z.produktId, rest]);
      const schwelle = ctx.config.bestandswarnungAb;
      if (schwelle !== null && alt > schwelle && rest <= schwelle) {
        await ctx.events.senden(c, "katalog.bestand_niedrig", { produktId: z.produktId, variantenId: z.variantenId, bestand: rest, schwelle });
      }
    }
  });
}

// --- Medien-Snapshot -------------------------------------------------------------------------------------------

async function loescheMedien(c: PoolClient, besitzer: string): Promise<void> {
  await c.query("DELETE FROM produktbilder WHERE medien_id IN (SELECT id FROM medien WHERE besitzer = $1) OR wartet_fuer = $1", [besitzer]);
  await c.query("DELETE FROM medien WHERE besitzer = $1", [besitzer]);
}

const CSS = readFileSync(join(__dirname, "..", "css", "katalog.css"));
const HTML_KOPF = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  } as const;
// Das Formular „In den Warenkorb“ (GET an den eigenen Warenkorb) braucht form-action 'self'; Schriften des Themes kommen von der eigenen Adresse.
const csp = (formular: boolean) => `default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action ${formular ? "'self'" : "'none'"}; frame-ancestors 'none'`;
const htmlKopf = (formular: boolean) => ({ ...HTML_KOPF, "Content-Security-Policy": csp(formular) });

function seitenOptionen(ctx: Ctx): SeitenOptionen {
  return { sprache: ctx.text("sprache"), waehrung: ctx.config.waehrung, t: (k, w) => ctx.text(k, w), seite: ctx.config.produktseite, kleinunternehmerHinweis: ctx.config.kleinunternehmerHinweis };
}

function routen(ctx: Ctx): Route<any, any>[] {
  const lesen = { oeffentlich: true as const, rate: { max: 120, fensterSek: 60 } };
  return [
    {
      methode: "GET", pfad: "/api/katalog/produkte", ...lesen, query: ListeQuery,
      handler: ({ query }) => db(ctx).tx(null, (c) => liste(ctx, c, query, false)),
    },
    {
      methode: "GET", pfad: "/api/katalog/produkte/:slug", ...lesen,
      handler: ({ params }) => db(ctx).tx(null, (c) => detail(ctx, c, "slug", params.slug!, false)),
    },
    {
      methode: "GET", pfad: "/api/katalog/admin/produkte", recht: BEARBEITEN, query: ListeQuery,
      handler: ({ query }) => db(ctx).tx(null, (c) => liste(ctx, c, query, true)),
    },
    {
      methode: "GET", pfad: "/api/katalog/admin/produkte/:id", recht: BEARBEITEN,
      handler: ({ params }) => db(ctx).tx(null, (c) => detail(ctx, c, "id", idAus(params), true)),
    },
    {
      methode: "POST", pfad: "/api/katalog/produkte", recht: BEARBEITEN, body: ProduktAnlegen,
      handler: async ({ body, nutzer }) => {
        const steuersatz = steuersatzFuer(ctx, body.steuersatz);
        const slug = body.slug ?? slugAus(body.sku);
        if (!slug) throw new HttpFehler("ungueltig", "Aus der SKU lässt sich kein Slug bilden, slug angeben");
        const p = await mitKonflikt(() => db(ctx).tx(nutzer!.id, async (c) => {
          const { rows } = await c.query<{ id: string }>(
            `INSERT INTO produkte (slug, sku, titel, beschreibung, kategorie, preis_cent, steuersatz, bestand, aktiv, optionen, pfand_cent, fertigung_tage)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12) RETURNING id`,
            [slug, body.sku, body.titel, body.beschreibung, body.kategorie, body.preisCent, steuersatz, body.bestand, body.aktiv, JSON.stringify(body.optionen), body.pfandCent, body.fertigungTage]);
          const id = rows[0]!.id;
          await fertigungPruefen(c, id);
          await ctx.audit.log(c, { aktion: "produkt_angelegt", ziel: id });
          await meldeProdukt(ctx, c, id);
          return detail(ctx, c, "id", id, true);
        }));
        return new Antwort(201, p);
      },
    },
    {
      methode: "PUT", pfad: "/api/katalog/produkte/:id", recht: BEARBEITEN, body: ProduktErsetzen,
      handler: async ({ params, body, nutzer }) => {
        const id = idAus(params);
        const steuersatz = steuersatzFuer(ctx, body.steuersatz);
        return mitKonflikt(() => db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c, id);
          if (body.optionen) {
            const { rows: vs } = await c.query<{ merkmale: Record<string, string> }>("SELECT merkmale FROM varianten WHERE produkt_id = $1", [id]);
            const unpassend = vs.find((v) => merkmaleFehler(body.optionen!, v.merkmale) !== null);
            if (unpassend) throw new HttpFehler("konflikt", "Optionen passen nicht mehr zu den vorhandenen Varianten, Varianten zuerst anpassen");
          }
          const { rowCount } = await c.query(
            `UPDATE produkte SET titel = $2, beschreibung = $3, kategorie = $4, preis_cent = $5, steuersatz = $6, bestand = $7, aktiv = $8,
                                 slug = COALESCE($9, slug), optionen = COALESCE($10::jsonb, optionen),
                                 pfand_cent = CASE WHEN $11::boolean THEN $12::integer ELSE pfand_cent END,
                                 fertigung_tage = CASE WHEN $13::boolean THEN $14::integer ELSE fertigung_tage END, geaendert = now() WHERE id = $1`,
            [id, body.titel, body.beschreibung, body.kategorie, body.preisCent, steuersatz, body.bestand, body.aktiv, body.slug ?? null,
              body.optionen ? JSON.stringify(body.optionen) : null, body.pfandCent !== undefined, body.pfandCent ?? null,
              body.fertigungTage !== undefined, body.fertigungTage ?? null]);
          if (!rowCount) throw new HttpFehler("nicht_gefunden", "Produkt nicht gefunden");
          await fertigungPruefen(c, id);
          await ctx.audit.log(c, { aktion: "produkt_geaendert", ziel: id });
          await meldeProdukt(ctx, c, id);
          return detail(ctx, c, "id", id, true);
        }), "Slug gibt es schon");
      },
    },
    {
      methode: "POST", pfad: "/api/katalog/produkte/:id/varianten", recht: BEARBEITEN, body: VarianteBody,
      handler: async ({ params, body, nutzer }) => {
        const id = idAus(params);
        eingerichtet(ctx);
        return new Antwort(201, await mitKonflikt(() => db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c, id);
          const { rows } = await c.query<{ n: number; pos: number }>("SELECT count(*)::int AS n, COALESCE(max(position) + 1, 0)::int AS pos FROM varianten WHERE produkt_id = $1", [id]);
          if (rows[0]!.n >= MAX_VARIANTEN) throw new HttpFehler("konflikt", `Höchstens ${MAX_VARIANTEN} Varianten je Produkt`);
          const fehler = merkmaleFehler(await optionenLesen(c, id), body.merkmale);
          if (fehler) throw new HttpFehler("ungueltig", fehler);
          const v = await c.query<{ id: string }>(
            "INSERT INTO varianten (produkt_id, sku, label, aufpreis_cent, bestand, position, aktiv, merkmale) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id",
            [id, body.sku, body.label, body.aufpreisCent, body.bestand, rows[0]!.pos, body.aktiv, JSON.stringify(body.merkmale)]);
          await ctx.audit.log(c, { aktion: "variante_angelegt", ziel: v.rows[0]!.id, details: { produkt: id } });
          return variantenListe(c, id);
        }), "Label, SKU oder Merkmale der Variante gibt es schon"));
      },
    },
    {
      methode: "PUT", pfad: "/api/katalog/produkte/:id/varianten/:vid", recht: BEARBEITEN, body: VarianteBody,
      handler: ({ params, body, nutzer }) => {
        const id = idAus(params);
        const vid = idAus(params, "vid");
        eingerichtet(ctx);
        return mitKonflikt(() => db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c, id);
          const fehler = merkmaleFehler(await optionenLesen(c, id), body.merkmale);
          if (fehler) throw new HttpFehler("ungueltig", fehler);
          const { rowCount } = await c.query(
            "UPDATE varianten SET sku = $3, label = $4, aufpreis_cent = $5, bestand = $6, aktiv = $7, merkmale = $8::jsonb WHERE id = $2 AND produkt_id = $1",
            [id, vid, body.sku, body.label, body.aufpreisCent, body.bestand, body.aktiv, JSON.stringify(body.merkmale)]);
          if (!rowCount) throw new HttpFehler("nicht_gefunden", "Variante nicht gefunden");
          await ctx.audit.log(c, { aktion: "variante_geaendert", ziel: vid, details: { produkt: id } });
          return variantenListe(c, id);
        }), "Label, SKU oder Merkmale der Variante gibt es schon");
      },
    },
    {
      methode: "DELETE", pfad: "/api/katalog/produkte/:id/varianten/:vid", recht: BEARBEITEN,
      handler: ({ params, nutzer }) => {
        const id = idAus(params);
        const vid = idAus(params, "vid");
        return db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c, id);
          const { rowCount } = await c.query("DELETE FROM varianten WHERE id = $2 AND produkt_id = $1", [id, vid]);
          if (!rowCount) throw new HttpFehler("nicht_gefunden", "Variante nicht gefunden");
          await ctx.audit.log(c, { aktion: "variante_geloescht", ziel: vid, details: { produkt: id } });
          return variantenListe(c, id);
        });
      },
    },
    {
      // Medien vorher per POST /api/medien hochladen. Reihenfolge = Position. Antwort: welche noch auf die Varianten warten.
      methode: "PUT", pfad: "/api/katalog/produkte/:id/bilder", recht: BEARBEITEN,
      body: z.object({ medienIds: z.array(Uuid).max(MAX_BILDER).refine((a) => new Set(a).size === a.length, "medienIds doppelt") }).strict(),
      handler: ({ params, body, nutzer }) => {
        const id = idAus(params);
        return db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c, id);
          const { rows } = await c.query<{ id: string; besitzer: string }>("SELECT id, besitzer FROM medien WHERE id = ANY($1::uuid[])", [body.medienIds]);
          const bekannt = new Map(rows.map((r) => [r.id, r.besitzer]));
          if (rows.some((r) => r.besitzer !== nutzer!.id)) throw new HttpFehler("ungueltig", "Bild gehört jemand anderem");
          await c.query("DELETE FROM produktbilder WHERE produkt_id = $1", [id]);
          for (const [i, m] of body.medienIds.entries()) {
            await c.query("INSERT INTO produktbilder (produkt_id, medien_id, wartet_fuer, position) VALUES ($1, $2, $3, $4)", [id, m, bekannt.has(m) ? null : nutzer!.id, i]);
          }
          await ctx.audit.log(c, { aktion: "bilder_gesetzt", ziel: id, details: { anzahl: body.medienIds.length } });
          return { wartet: body.medienIds.filter((m: string) => !bekannt.has(m)) };
        });
      },
    },
    {
      // Text (CSV, UTF-8). modus=pruefen schreibt nie. Eine fehlerhafte Zeile: 400 mit details = [{ zeile, meldung }], nichts geschrieben.
      methode: "POST", pfad: "/api/katalog/import", recht: BEARBEITEN, rate: { max: 10, fensterSek: 60 },
      query: z.object({ modus: z.enum(["pruefen", "uebernehmen"]).default("pruefen") }).strict(),
      roh: { maxBytes: 1024 * 1024, typen: ["text/csv", "text/plain"] },
      handler: async ({ query, body, nutzer }) => {
        eingerichtet(ctx);
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(body as Buffer); } catch { throw new HttpFehler("ungueltig", "Datei ist kein UTF-8"); }
        return mitKonflikt(() => db(ctx).tx(nutzer!.id, (c) => importiere(ctx, c, nutzer!.id, text, query.modus === "uebernehmen")), "SKU oder Slug wurde gerade anderswo vergeben, bitte nochmal");
      },
    },
    // --- SSR ---
    {
      methode: "GET", pfad: "/katalog/katalog.css", oeffentlich: true,
      handler: () => new Antwort(200, CSS, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" }),
    },
    {
      methode: "GET", pfad: "/katalog", ...lesen,
      query: ListeQuery.pick({ kategorie: true, nach: true }).strict(),
      handler: async ({ query }) => {
        const d = await db(ctx).tx(null, (c) => liste(ctx, c, { ...query, sortierung: "neu", limit: 24 }, false));
        return new Antwort(200, Buffer.from(listeHtml(seitenOptionen(ctx), { produkte: d.produkte.map((p) => ({ ...p, bild: p.bild })), weiter: d.weiter, kategorie: query.kategorie ?? null })), htmlKopf(false));
      },
    },
    {
      methode: "GET", pfad: "/katalog/:slug", ...lesen,
      handler: async ({ params }) => {
        const p = await db(ctx).tx(null, (c) => detail(ctx, c, "slug", params.slug!, false));
        const o = seitenOptionen(ctx);
        const html = produktHtml(o, {
          id: p.id, fertigungTage: p.fertigungTage, slug: p.slug, titel: p.titel, kategorie: p.kategorie, beschreibung: p.beschreibung, steuersatz: p.steuersatz, sku: p.sku ?? "",
          preisCent: p.preisCent, pfandCent: p.pfandCent, preisMinCent: p.preisMinCent, preisMaxCent: p.preisMaxCent, lieferbar: p.lieferbar, bild: p.bild,
          bilder: p.bilder.map((b) => ({ id: b.id, varianten: b.varianten })), varianten: p.varianten,
        });
        return new Antwort(200, Buffer.from(html), htmlKopf(html.includes('<form class="katalog-kaufen"')));
      },
    },
  ];
}

export default defineModul({
  name: "katalog",
  version: "0.2.0",
  zweck: "Produkte, Varianten, Bilder, Preise und CSV-Import.",
  status: "live",
  // Noch nicht gemessen (null): `npm run messen` trägt die Werte ein.
  bedarf: { ramMb: 15, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["medien"],
  nutzt: [],
  config: KatalogConfig,
  rechte: [BEARBEITEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { admin: "./ui/admin", navigation: [{ label: "Produkte", pfad: "/katalog" }] },
  texte: {
    de: {
      sprache: "de", listeTitel: "Produkte", leer: "Noch keine Produkte.", weiter: "Weiter", ab: "ab {preis}", nichtLieferbar: "Nicht lieferbar",
      zurueck: "Alle Produkte", varianten: "Varianten", steuer: "inkl. {satz} % USt.", pfand: "zzgl. {preis} Pfand",
      fertigung: "Wird nach deiner Bestellung gefertigt, fertig in ca. {tage} Tagen.", kaufen: "In den Warenkorb", variante: "Variante", menue: "Menü", impressum: "Impressum", datenschutz: "Datenschutz",
    },
    en: {
      sprache: "en", listeTitel: "Products", leer: "No products yet.", weiter: "Next", ab: "from {preis}", nichtLieferbar: "Not available",
      zurueck: "All products", varianten: "Variants", steuer: "incl. {satz} % tax", pfand: "plus {preis} deposit",
      fertigung: "Made to order, ready in about {tage} days.", kaufen: "Add to cart", variante: "Variant", menue: "Menu", impressum: "Legal notice", datenschutz: "Privacy",
    },
  },
  events: {
    sendet: { "katalog.produkt_geaendert": ProduktGeaendert, "katalog.bestand_niedrig": BestandNiedrig },
    hoert: {
      // Doppelt zugestellt bucht nichts mehr (bestand_buchungen).
      "bestellung.aufgegeben": async (d, ctx) => { await bucheBestand(ctx, BestellungAufgegeben.parse(d)); },
      // Snapshot merken; zugeordnete Bilder des Besitzers werden sichtbar, die eines anderen entfallen.
      "medien.hochgeladen": async (d, ctx) => {
        const m = z.object({ id: Uuid, besitzer: Uuid, varianten: z.array(z.string()) }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("INSERT INTO medien (id, besitzer, varianten) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING", [m.id, m.besitzer, m.varianten]);
          await c.query("UPDATE produktbilder SET wartet_fuer = NULL WHERE medien_id = $1 AND wartet_fuer = $2", [m.id, m.besitzer]);
          await c.query("DELETE FROM produktbilder WHERE medien_id = $1 AND wartet_fuer IS NOT NULL", [m.id]);
        });
      },
      "medien.geloescht": async (d, ctx) => {
        const m = z.object({ id: Uuid, besitzer: Uuid }).parse(d);
        await db(ctx).tx(null, async (c) => {
          await c.query("DELETE FROM produktbilder WHERE medien_id = $1", [m.id]);
          await c.query("DELETE FROM medien WHERE id = $1", [m.id]);
        });
      },
      "konto.geloescht": async (d, ctx) => {
        const { id } = z.object({ id: Uuid }).parse(d);
        await db(ctx).tx(null, (c) => loescheMedien(c, id));
      },
    },
  },
  daten: [
    { tabelle: "medien", personenbezug: ["besitzer (Konto-ID des Hochladenden)"], zweck: "Produktbilder zuordnen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const { rows } = await c.query<{ id: string }>("SELECT id FROM medien WHERE besitzer = $1 ORDER BY id", [id]);
    return { medien: rows.map((r) => r.id) };
  }),
  loeschen: async (id, ctx) => { await db(ctx).tx(id, (c) => loescheMedien(c, id)); },
  ports: {
    preis: {
      ein: PreisEin,
      aus: PreisAus,
      fn: async (ein: z.output<typeof PreisEin>, ctx: Ctx) => {
        const { waehrung } = eingerichtet(ctx);
        return db(ctx).tx(null, async (c) => {
          const pIds = [...new Set(ein.positionen.map((p) => p.produktId))];
          const vIds = [...new Set(ein.positionen.flatMap((p) => (p.variantenId ? [p.variantenId] : [])))];
          const { rows: ps } = await c.query<{ id: string; sku: string; titel: string; preis_cent: number; steuersatz: number; bestand: number | null; pfand_cent: number | null }>(
            "SELECT id, sku, titel, preis_cent, steuersatz::float8 AS steuersatz, bestand, pfand_cent FROM produkte WHERE id = ANY($1::uuid[]) AND aktiv", [pIds]);
          const { rows: vs } = await c.query<{ id: string; produkt_id: string; sku: string | null; label: string; aufpreis_cent: number; bestand: number | null }>(
            "SELECT id, produkt_id, sku, label, aufpreis_cent, bestand FROM varianten WHERE (id = ANY($1::uuid[]) OR produkt_id = ANY($2::uuid[])) AND aktiv", [vIds, pIds]);
          const produkt = new Map(ps.map((p) => [p.id, p]));
          const variante = new Map(vs.map((v) => [v.id, v]));
          const hatVarianten = new Set(vs.map((v) => v.produkt_id));
          return {
            waehrung,
            positionen: ein.positionen.map((pos, i) => {
              const p = produkt.get(pos.produktId);
              const v = pos.variantenId ? variante.get(pos.variantenId) : undefined;
              if (!p || (pos.variantenId ? !v || v.produkt_id !== p.id : hatVarianten.has(p.id))) throw new NichtVerfuegbar(i);
              const bestand = v ? v.bestand : p.bestand;
              return {
                produktId: p.id, variantenId: v?.id ?? null, sku: v?.sku ?? p.sku, titel: p.titel, variantenLabel: v?.label ?? null,
                preisCent: p.preis_cent + (v?.aufpreis_cent ?? 0), steuersatz: ctx.config.kleinunternehmerHinweis ? 0 : p.steuersatz, bestand, lieferbar: lieferbar(bestand), pfandCent: p.pfand_cent,
              };
            }),
          };
        });
      },
    },
  },
  smoke: async (ctx) => {
    await ctx.db?.tx(null, async (c) => {
      await c.query("SELECT count(*) FROM produkte");
      await c.query("SELECT count(*) FROM varianten");
    });
  },
  routen,
});
