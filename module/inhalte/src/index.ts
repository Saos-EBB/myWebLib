import { join } from "node:path";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import { BLOCK_SCHEMAS, BLOCK_TYPEN, BildQuelle, FREMDER_TYP, bloeckeSchema, type Block, type BlockTyp } from "./bloecke";
import { suchtext } from "./suchtext";

/**
 * Modul `inhalte`: Seiten aus Blöcken (Handoff docs/kernel/module/inhalte.md).
 * Schritt 1: Manifest, Tabelle `seiten`, Block-Schemas, Speichern und Admin-Lesen. Speichern steht im Audit (k07).
 * Öffentliches Lesen, SSR und Sitemap kommen mit Schritt 2.
 */

export const PFAD = /^[a-z0-9][a-z0-9-]{0,79}$/;

const kurzText = z.string().trim().min(1).max(200);

/** Rahmen um alle Seiten (Kopf mit Logo, Navigation, Fußzeile). Navigation: `#anker` auf der Seite oder `/pfad`. */
export const Rahmen = z.object({
  logo: BildQuelle.optional(),
  fusszeile: kurzText.optional(),
  navigation: z.array(z.object({ label: kurzText, pfad: z.string().regex(/^(#[a-z][a-z0-9-]{0,50}|\/[a-z0-9/-]{0,80})$/, "Pfad als #anker oder /pfad") }).strict()).max(10).optional(),
  /** Weitere Links in der Fußzeile neben Impressum und Datenschutz (z. B. Widerruf, Versand), nur `/pfad`. */
  fusslinks: z.array(z.object({ label: kurzText, pfad: z.string().regex(/^\/[a-z0-9/-]{1,80}$/, "Pfad als /pfad") }).strict()).max(6).optional(),
}).strict();

/** Angaben für JSON-LD `LocalBusiness` (Suchmaschinen), Port von skeletons/s2-product/web/seo.ts localBusinessJsonLd. */
export const Geschaeft = z.object({
  typ: z.string().regex(/^[A-Za-z]{1,40}$/, "Schema.org-Typ, z. B. Restaurant"),
  adresse: z.object({ strasse: kurzText, plz: kurzText, ort: kurzText, land: z.string().regex(/^[A-Z]{2}$/, "Land als ISO-Code, z. B. AT") }).strict(),
  kueche: kurzText.optional(),
  telefon: kurzText.optional(),
}).strict();

export const InhalteConfig = z.object({
  rahmen: Rahmen.optional(),
  geschaeft: Geschaeft.optional(),
  /** Pfad der Seite, die unter `/` erscheint. */
  startseite: z.string().regex(PFAD).default("start"),
  /** Block-Typen, die der Mandant nutzen darf. Andere werden beim Speichern abgelehnt. */
  bloecke: z.array(z.enum(BLOCK_TYPEN as [BlockTyp, ...BlockTyp[]])).min(1).default(BLOCK_TYPEN),
  /**
   * Block-Typen anderer Module (`<modul>.<name>`), die Seiten enthalten dürfen, oben in der Liste und je Schritt der 3D-Bühne.
   * Beim Speichern muss das Modul aktiv sein und seinen Port `bloecke_pruefen` mit ok beantworten.
   */
  fremdeBloecke: z.array(z.string().regex(FREMDER_TYP, "<modul>.<name>")).max(20).refine((a) => new Set(a).size === a.length, "Typ doppelt").default([]),
}).strict();
export type InhalteConfig = z.output<typeof InhalteConfig>;

export interface Seite {
  readonly pfad: string;
  readonly titel: string;
  readonly beschreibung: string;
  readonly bloecke: Block[];
  readonly veroeffentlicht: boolean;
  readonly version: number;
  readonly geaendert: string;
}

const SeiteGeaendert = z.object({ pfad: z.string(), version: z.number().int(), veroeffentlicht: z.boolean() }).strict();

const SPALTEN = "pfad, titel, beschreibung, bloecke, veroeffentlicht, version, geaendert";
const zeile = (r: Record<string, unknown>): Seite => ({ ...(r as unknown as Seite), geaendert: (r.geaendert as Date).toISOString() });

function db(ctx: ModulKontext<InhalteConfig>) {
  if (!ctx.db) throw new HttpFehler("intern", "inhalte läuft ohne DB");
  return ctx.db;
}

/** Port `suchindex` (Vertrag: module/suche/AGENTS.md): veröffentlichte Seiten als Suchtext, mit `id` eine, sonst seitenweise alle. */
const SuchEin = z.object({ id: z.string().min(1).max(200).optional(), nach: z.string().min(1).max(200).optional() }).strict();
const SuchEintrag = z.object({
  refId: z.string().min(1).max(200), titel: z.string(), text: z.string(), pfad: z.string(),
  sichtbarkeit: z.literal("oeffentlich"), besitzer: z.null(),
});
const SuchAus = z.object({ eintraege: z.array(SuchEintrag).max(500), weiter: z.string().nullable() });
const SUCH_SEITE = 200;

/** Eine Prüfung für PUT, Port und Freigabe: gleiche Pfade (`0.typ`, `1.daten.bilder`), gleiche Meldungen. */
export type BlockFehler = { pfad: string; meldung: string };
export function pruefeBloecke(erlaubt: readonly BlockTyp[], bloecke: unknown, fremde: readonly string[] = []): { ok: true; bloecke: Block[] } | { ok: false; fehler: BlockFehler[] } {
  const r = bloeckeSchema(erlaubt, fremde).safeParse(bloecke);
  if (r.success) return { ok: true, bloecke: r.data };
  return { ok: false, fehler: r.error.issues.map((i) => ({ pfad: i.path.join("."), meldung: i.message })) };
}

/**
 * Blöcke anderer Module prüfen: Typ in `fremdeBloecke`, Modul aktiv, Port `bloecke_pruefen` sagt ok. Gilt für Blöcke der Seite
 * und für `bloecke` in den Schritten der 3D-Bühne. Fehlerpfade wie bei den eigenen Blöcken (`0.daten.…`).
 */
export async function pruefeFremde(ctx: ModulKontext<InhalteConfig>, bloecke: readonly { typ: string; daten?: unknown }[]): Promise<BlockFehler[]> {
  const fremd = ctx.config.fremdeBloecke;
  const eintraege: { pfad: string; typ: string; daten: unknown }[] = [];
  const fehler: BlockFehler[] = [];
  bloecke.forEach((b, i) => {
    if (fremd.includes(b.typ)) eintraege.push({ pfad: String(i), typ: b.typ, daten: b.daten });
    if (b.typ === "inhalte.buehne3d") {
      const schritte = ((b.daten as { schritte?: { bloecke?: { typ: string; daten?: unknown }[] }[] } | undefined)?.schritte) ?? [];
      schritte.forEach((s, si) => (s.bloecke ?? []).forEach((x, xi) => {
        const pfad = `${i}.daten.schritte.${si}.bloecke.${xi}`;
        if (!fremd.includes(x.typ)) fehler.push({ pfad: `${pfad}.typ`, meldung: `Block-Typ ${JSON.stringify(x.typ)} steht nicht in fremdeBloecke` });
        else eintraege.push({ pfad, typ: x.typ, daten: x.daten });
      }));
    }
  });
  const jeModul = new Map<string, typeof eintraege>();
  for (const e of eintraege) jeModul.set(e.typ.split(".")[0]!, [...(jeModul.get(e.typ.split(".")[0]!) ?? []), e]);
  for (const [modul, liste] of jeModul) {
    const port = ctx.ports[modul]?.bloecke_pruefen;
    if (!port) {
      for (const e of liste) fehler.push({ pfad: `${e.pfad}.typ`, meldung: `Modul '${modul}' ist nicht aktiv, Block ${JSON.stringify(e.typ)} nicht möglich` });
      continue;
    }
    let r: { ok: boolean; fehler?: BlockFehler[] };
    try {
      r = (await port({ bloecke: liste.map((e) => ({ typ: e.typ, daten: e.daten })) })) as typeof r;
    } catch (e) {
      ctx.log("error", "inhalte: Prüfung fremder Blöcke fehlgeschlagen", { modul, fehler: e instanceof Error ? e.name : "unbekannt" });
      for (const x of liste) fehler.push({ pfad: `${x.pfad}.typ`, meldung: `Block ${JSON.stringify(x.typ)} konnte nicht geprüft werden` });
      continue;
    }
    if (r.ok) continue;
    for (const f of r.fehler ?? []) {
      const [idx, ...rest] = f.pfad.split(".");
      const ziel = liste[Number(idx)];
      fehler.push({ pfad: ziel ? [ziel.pfad, ...rest].join(".") : f.pfad, meldung: f.meldung });
    }
  }
  return fehler;
}

const BlockFehlerSchema = z.object({ pfad: z.string(), meldung: z.string() });
const SeiteKurz = z.object({ pfad: z.string(), titel: z.string(), veroeffentlicht: z.boolean(), version: z.number().int() });
const SeiteVoll = z.object({
  pfad: z.string(), titel: z.string(), beschreibung: z.string(), bloecke: z.array(z.object({ typ: z.string(), daten: z.unknown(), anker: z.string().optional() })),
  veroeffentlicht: z.boolean(), version: z.number().int(), geaendert: z.string(),
});

/** Anzeigenamen für den Editor (Studio). */
const TYP_TITEL: Record<BlockTyp, string> = {
  "inhalte.text": "Text", "inhalte.bild": "Bild", "inhalte.galerie": "Galerie",
  "inhalte.speisekarte": "Speisekarte", "inhalte.buehne3d": "3D-Bühne", "inhalte.fakten": "Fakten", "inhalte.fotobuehne": "Fotobühne",
};

/** Hört `studio.freigegeben`: gleiche Prüfung wie der PUT, Upsert mit veröffentlicht, idempotent. */
const StudioFreigegeben = z.object({
  art: z.literal("seite"), pfad: z.string(), version: z.number().int(), titel: z.string(), beschreibung: z.string(), bloecke: z.array(z.unknown()),
});

function pfadAus(params: Readonly<Record<string, string>>): string {
  const p = params.pfad ?? "";
  if (!PFAD.test(p)) throw new HttpFehler("ungueltig", "Pfad nur a-z 0-9 -, höchstens 80 Zeichen");
  return p;
}

function routen(ctx: ModulKontext<InhalteConfig>): Route<any, any>[] {
  const SeiteBody = z.object({
    titel: z.string().trim().min(1).max(200),
    beschreibung: z.string().trim().max(300).default(""),
    bloecke: bloeckeSchema(ctx.config.bloecke, ctx.config.fremdeBloecke),
    veroeffentlicht: z.boolean().default(false),
  }).strict();
  const fremdeOderFehler = async (bloecke: readonly { typ: string; daten?: unknown }[]) => {
    const f = await pruefeFremde(ctx, bloecke);
    if (f.length) throw new HttpFehler("ungueltig", "Blöcke ungültig", f.map((x) => ({ pfad: `bloecke.${x.pfad}`, meldung: x.meldung })));
  };

  return [
    {
      methode: "GET", pfad: "/api/inhalte/admin/seiten", recht: "inhalte.bearbeiten",
      handler: async () => {
        const r = await db(ctx).tx(null, (c) => c.query("SELECT pfad, titel, veroeffentlicht, version, geaendert FROM seiten ORDER BY pfad"));
        return { startseite: ctx.config.startseite, seiten: r.rows.map((x) => ({ ...x, geaendert: (x.geaendert as Date).toISOString() })) };
      },
    },
    {
      methode: "GET", pfad: "/api/inhalte/admin/seiten/:pfad", recht: "inhalte.bearbeiten",
      handler: async ({ params }) => {
        const pfad = pfadAus(params);
        const r = await db(ctx).tx(null, (c) => c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1`, [pfad]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Seite gibt es nicht");
        return zeile(r.rows[0]);
      },
    },
    {
      // Öffentlich: nur veröffentlichte Seiten, alles andere ist 404 (auch unveröffentlicht, kein Abklopfen). Für die App und den Export.
      methode: "GET", pfad: "/api/inhalte/seiten/:pfad", oeffentlich: true, rate: { max: 120, fensterSek: 60 },
      handler: async ({ params }) => {
        const pfad = pfadAus(params);
        const r = await db(ctx).tx(null, (c) => c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1 AND veroeffentlicht`, [pfad]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Seite gibt es nicht");
        const s = zeile(r.rows[0]);
        return { pfad: s.pfad, titel: s.titel, beschreibung: s.beschreibung, bloecke: s.bloecke, version: s.version, ...(ctx.config.rahmen ? { rahmen: ctx.config.rahmen } : {}) };
      },
    },
    {
      methode: "PUT", pfad: "/api/inhalte/seiten/:pfad", recht: "inhalte.bearbeiten", body: SeiteBody,
      handler: async ({ params, body, nutzer }) => {
        const pfad = pfadAus(params);
        const b = body as z.output<typeof SeiteBody>;
        await fremdeOderFehler(b.bloecke);
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query(
            `INSERT INTO seiten (pfad, titel, beschreibung, bloecke, veroeffentlicht) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (pfad) DO UPDATE SET titel = EXCLUDED.titel, beschreibung = EXCLUDED.beschreibung,
               bloecke = EXCLUDED.bloecke, veroeffentlicht = EXCLUDED.veroeffentlicht,
               version = seiten.version + 1, geaendert = now()
             RETURNING ${SPALTEN}`,
            [pfad, b.titel, b.beschreibung, JSON.stringify(b.bloecke), b.veroeffentlicht],
          );
          const s = zeile(r.rows[0]);
          await ctx.events.senden(c, "inhalte.seite_geaendert", { pfad, version: s.version, veroeffentlicht: s.veroeffentlicht });
          await ctx.audit.log(c, { aktion: "seite_gespeichert", ziel: pfad, details: { version: s.version, veroeffentlicht: s.veroeffentlicht } });
          return s;
        });
      },
    },
  ];
}

async function freigabeUebernehmen(daten: unknown, ctx: ModulKontext<InhalteConfig>): Promise<void> {
  const e = StudioFreigegeben.safeParse(daten);
  const ziel = e.success ? e.data.pfad : undefined;
  const abgelehnt = async (grund: string) => {
    ctx.log("warn", "Freigabe aus studio abgelehnt", { pfad: ziel, grund });
    await db(ctx).tx(null, (c) => ctx.audit.log(c, { aktion: "freigabe_abgelehnt", ...(ziel && PFAD.test(ziel) ? { ziel } : {}), grund }));
  };
  if (!e.success || !PFAD.test(e.data.pfad)) return abgelehnt("Event passt nicht zum Schema");
  const d = e.data;
  const titel = z.string().trim().min(1).max(200).safeParse(d.titel);
  const beschr = z.string().trim().max(300).safeParse(d.beschreibung);
  const p = pruefeBloecke(ctx.config.bloecke, d.bloecke, ctx.config.fremdeBloecke);
  if (!titel.success || !beschr.success) return abgelehnt("Titel oder Beschreibung ungültig");
  if (!p.ok) return abgelehnt(`Blöcke ungültig: ${p.fehler.map((f) => f.pfad).join(", ")}`);
  const fremdFehler = await pruefeFremde(ctx, p.bloecke);
  if (fremdFehler.length) return abgelehnt(`Blöcke ungültig: ${fremdFehler.map((f) => f.pfad).join(", ")}`);
  await db(ctx).tx(null, async (c) => {
    // Vergleich in der DB: jsonb ordnet Schlüssel um, ein Textvergleich in JS wäre unzuverlässig.
    const gleich = await c.query(
      "SELECT (titel = $2 AND beschreibung = $3 AND bloecke = $4::jsonb AND veroeffentlicht) AS gleich FROM seiten WHERE pfad = $1 FOR UPDATE",
      [d.pfad, titel.data, beschr.data, JSON.stringify(p.bloecke)],
    );
    if (gleich.rows[0]?.gleich === true) return;
    const r = await c.query(
      `INSERT INTO seiten (pfad, titel, beschreibung, bloecke, veroeffentlicht) VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (pfad) DO UPDATE SET titel = EXCLUDED.titel, beschreibung = EXCLUDED.beschreibung,
         bloecke = EXCLUDED.bloecke, veroeffentlicht = true, version = seiten.version + 1, geaendert = now()
       RETURNING ${SPALTEN}`,
      [d.pfad, titel.data, beschr.data, JSON.stringify(p.bloecke)],
    );
    const s = zeile(r.rows[0]);
    await ctx.events.senden(c, "inhalte.seite_geaendert", { pfad: d.pfad, version: s.version, veroeffentlicht: true });
    await ctx.audit.log(c, { aktion: "seite_gespeichert", ziel: d.pfad, details: { version: s.version, veroeffentlicht: true, quelle: "studio" } });
  });
}

export default defineModul({
  name: "inhalte",
  version: "0.1.0",
  zweck: "Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, Fotobühne, 3D-Bühne.",
  status: "live",
  bedarf: { ramMb: 4, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  // bestellung (Kaufen, Zubehör) und kontakt (Formular) liefern Blöcke über den Port bloecke_pruefen; ist das Modul nicht aktiv, sind seine Typen nicht erlaubt.
  nutzt: ["bestellung", "kontakt"],
  config: InhalteConfig,
  rechte: ["inhalte.bearbeiten"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: { bloecke: "./ui/bloecke" },
  events: {
    sendet: { "inhalte.seite_geaendert": SeiteGeaendert },
    hoert: { "studio.freigegeben": freigabeUebernehmen },
  },
  ports: {
    suchindex: {
      ein: SuchEin,
      aus: SuchAus,
      fn: async ({ id, nach }: z.output<typeof SuchEin>, ctx) => {
        // Gespeicherte Blöcke sind beim Speichern geprüft; ein Eintrag, der nicht mehr lesbar ist, bleibt draußen.
        const r = await db(ctx).tx(null, (c) => id !== undefined
          ? c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1 AND veroeffentlicht`, [id])
          : c.query(`SELECT ${SPALTEN} FROM seiten WHERE veroeffentlicht AND ($1::text IS NULL OR pfad > $1) ORDER BY pfad LIMIT $2`, [nach ?? null, SUCH_SEITE + 1]));
        const mehr = id === undefined && r.rows.length > SUCH_SEITE;
        const seiten = r.rows.slice(0, SUCH_SEITE).map(zeile);
        return {
          eintraege: seiten.map((s) => ({ refId: s.pfad, titel: s.titel, text: [s.beschreibung, suchtext(s.bloecke)].filter(Boolean).join("\n"), pfad: `/${s.pfad}`, sichtbarkeit: "oeffentlich" as const, besitzer: null })),
          weiter: mehr ? seiten[seiten.length - 1]!.pfad : null,
        };
      },
    },
    // Für studio (Editor): Schemas, Prüfung und Ausgangsstand. Rechte prüft der Aufrufer.
    bloecke_schema: {
      ein: z.object({}).strict(),
      aus: z.object({ typen: z.array(z.object({ typ: z.string(), titel: z.string().optional(), schema: z.record(z.string(), z.unknown()) })) }),
      fn: (_e: unknown, ctx) => ({
        typen: ctx.config.bloecke.map((typ: BlockTyp) => ({
          typ, titel: TYP_TITEL[typ],
          schema: z.toJSONSchema(BLOCK_SCHEMAS[typ], { io: "input", unrepresentable: "any", target: "draft-2020-12" }) as Record<string, unknown>,
        })),
      }),
    },
    bloecke_pruefen: {
      ein: z.object({ bloecke: z.unknown() }),
      aus: z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), fehler: z.array(BlockFehlerSchema) })]),
      fn: async ({ bloecke }: { bloecke: unknown }, ctx) => {
        const r = pruefeBloecke(ctx.config.bloecke, bloecke, ctx.config.fremdeBloecke);
        if (!r.ok) return { ok: false as const, fehler: r.fehler };
        const f = await pruefeFremde(ctx, r.bloecke);
        return f.length ? { ok: false as const, fehler: f } : { ok: true as const };
      },
    },
    seiten: {
      ein: z.object({}).strict(),
      aus: z.array(SeiteKurz),
      fn: async (_e: unknown, ctx) => (await db(ctx).tx(null, (c) => c.query("SELECT pfad, titel, veroeffentlicht, version FROM seiten ORDER BY pfad"))).rows,
    },
    seite_lesen: {
      ein: z.object({ pfad: z.string().regex(PFAD) }),
      aus: SeiteVoll.nullable(),
      fn: async ({ pfad }: { pfad: string }, ctx) => {
        const r = await db(ctx).tx(null, (c) => c.query(`SELECT ${SPALTEN} FROM seiten WHERE pfad = $1`, [pfad]));
        return r.rows[0] ? zeile(r.rows[0]) : null;
      },
    },
  },
  // Seiten enthalten keine Personendaten (Handoff): kein export/loeschen nötig.
  daten: "keine",
  smoke: async (ctx) => {
    if (!ctx.db) return;
    await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM seiten LIMIT 1"));
  },
});

export { suchtext } from "./suchtext";
export { ANKER, BLOCK_SCHEMAS, BLOCK_TYPEN, bloeckeSchema, type Block, type BlockTyp } from "./bloecke";
export { filtereKarte, type KartenAuswahl, type KartenTreffer } from "./karte-filter";
export { ausClient, seiteAusClient, themeAusS2, S2_TOKEN_ZU_KERNEL, type AusClient, type S1Client, type S2Client } from "./aus-client";
