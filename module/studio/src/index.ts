import { join } from "node:path";
import { z } from "zod";
import type { PoolClient } from "pg";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Route } from "@mylib/kernel";
import { aktivesLayout, etagVon, FARBNAMEN, LAYOUT, pruefeStil, StilInhalt, stilCss, type StilFehler, type StilGrenzen } from "./stil";

/**
 * Modul `studio`: Owner-Editor für Seiten und Stil (docs/kernel/module/studio.md). Der Owner bearbeitet nur Daten:
 * Blöcke (Prüfung über die Ports von `inhalte`), Farb-Tokens und Layout aus Listen der Config. Kein Code, keine Modul-Schalter.
 * Ablauf: Entwurf (PUT) → Vorschau → Freigeben (Version, Event `studio.freigegeben`) → inhalte hört und veröffentlicht.
 */

/** Gleiche Regex wie in inhalte (ein Segment); studio importiert kein anderes Modul (k02/k14). */
const PFAD = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const StudioConfig = z.object({
  /** Farb-Tokens, die der Owner ändern darf. Standard: keine. */
  farben: z.array(z.enum(FARBNAMEN as [string, ...string[]])).default([]),
  /** Layouts (`<modul>.<name>`), zwischen denen der Owner wählen darf. Standard: keine Wahl. */
  layouts: z.array(z.string().regex(LAYOUT)).default([]),
}).strict();
export type StudioConfig = z.output<typeof StudioConfig>;
type Ctx = ModulKontext<StudioConfig>;

const Freigegeben = z.object({
  art: z.literal("seite"), pfad: z.string(), version: z.number().int(), titel: z.string(), beschreibung: z.string(),
  bloecke: z.array(z.object({ typ: z.string(), daten: z.unknown() })),
}).strict();

const SeiteInhalt = z.object({ titel: z.string(), beschreibung: z.string(), bloecke: z.array(z.object({ typ: z.string(), daten: z.unknown() })) });
type SeiteInhalt = z.output<typeof SeiteInhalt>;

const Id = z.uuid();
const Stand = z.number().int().min(0).max(1_000_000);

function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "studio läuft ohne DB");
  return ctx.db;
}
const grenzen = (ctx: Ctx): StilGrenzen => ({ farben: ctx.config.farben, layouts: ctx.config.layouts });

function pfadAus(params: Readonly<Record<string, string>>): string {
  const p = params.pfad ?? "";
  if (!PFAD.test(p)) throw new HttpFehler("ungueltig", "Pfad nur a-z 0-9 -, höchstens 80 Zeichen");
  return p;
}
function idAus(params: Readonly<Record<string, string>>): string {
  const r = Id.safeParse(params.id);
  if (!r.success) throw new HttpFehler("nicht_gefunden", "Entwurf gibt es nicht");
  return r.data;
}

type Inhalte = {
  bloecke_schema(e: object): Promise<{ typen: { typ: string; titel?: string; schema: Record<string, unknown> }[] }>;
  bloecke_pruefen(e: { bloecke: unknown }): Promise<{ ok: true } | { ok: false; fehler: { pfad: string; meldung: string }[] }>;
  seiten(e: object): Promise<{ pfad: string; titel: string; veroeffentlicht: boolean; version: number }[]>;
  seite_lesen(e: { pfad: string }): Promise<{ pfad: string; titel: string; beschreibung: string; bloecke: { typ: string; daten: unknown }[]; veroeffentlicht: boolean; version: number } | null>;
};
function inhalte(ctx: Ctx): Inhalte {
  const p = ctx.ports.inhalte;
  if (!p) throw new HttpFehler("intern", "inhalte ist nicht aktiv");
  return p as unknown as Inhalte;
}

const ungueltig = (nachricht: string, details: StilFehler[]) => new HttpFehler("ungueltig", nachricht, details);

/** Blöcke über inhalte prüfen: derselbe Fehlerpfad wie beim PUT von inhalte, hier mit Präfix `bloecke.`. */
async function pruefeSeite(ctx: Ctx, s: SeiteInhalt): Promise<void> {
  const r = await inhalte(ctx).bloecke_pruefen({ bloecke: s.bloecke });
  if (!r.ok) throw ungueltig("Blöcke ungültig", r.fehler.map((f) => ({ pfad: `bloecke.${f.pfad}`, nachricht: f.meldung })));
}
function pruefeStilOderWirf(ctx: Ctx, s: StilInhalt): void {
  const f = pruefeStil(s, grenzen(ctx), ctx.theme);
  if (f.length) throw ungueltig("Stil außerhalb des Rahmens", f);
}

interface Entwurf { id: string; art: "seite" | "stil"; pfad: string | null; inhalt: Record<string, unknown>; stand: number; autor_id: string | null; geaendert: Date }

/** Optimistisches Sperren: neuer Entwurf nur mit stand 0, sonst muss der Stand stimmen, sonst 409. */
async function speichereEntwurf(c: PoolClient, art: "seite" | "stil", pfad: string | null, inhalt: unknown, stand: number, autor: string | null): Promise<Entwurf> {
  const alt = await c.query<Entwurf>("SELECT * FROM entwuerfe WHERE art = $1 AND pfad IS NOT DISTINCT FROM $2 FOR UPDATE", [art, pfad]);
  const konflikt = new HttpFehler("konflikt", "Der Entwurf wurde inzwischen geändert. Bitte neu laden.");
  if (!alt.rows[0]) {
    if (stand !== 0) throw konflikt;
    try {
      return (await c.query<Entwurf>("INSERT INTO entwuerfe (art, pfad, inhalt, autor_id) VALUES ($1, $2, $3, $4) RETURNING *", [art, pfad, JSON.stringify(inhalt), autor])).rows[0]!;
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw konflikt;
      throw e;
    }
  }
  if (alt.rows[0].stand !== stand) throw konflikt;
  return (await c.query<Entwurf>(
    "UPDATE entwuerfe SET inhalt = $2, stand = stand + 1, autor_id = $3, geaendert = now() WHERE id = $1 RETURNING *",
    [alt.rows[0].id, JSON.stringify(inhalt), autor],
  )).rows[0]!;
}

/** Hängt eine Version an und sendet bei Seiten das Event. Aufrufer hat schon geprüft. */
async function veroeffentliche(ctx: Ctx, c: PoolClient, art: "seite" | "stil", pfad: string | null, inhalt: Record<string, unknown>, von: string | null, ausVersion: number | null): Promise<number> {
  const r = await c.query<{ id: string }>(
    "INSERT INTO versionen (art, pfad, inhalt, freigegeben_von, aus_version) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id",
    [art, pfad, JSON.stringify(inhalt), von, ausVersion],
  );
  const version = Number(r.rows[0]!.id);
  if (art === "seite") {
    const s = SeiteInhalt.parse(inhalt);
    await ctx.events.senden(c, "studio.freigegeben", { art: "seite", pfad, version, titel: s.titel, beschreibung: s.beschreibung, bloecke: s.bloecke });
  }
  return version;
}

const Versionsnummer = z.string().regex(/^[0-9]{1,15}$/);

function routen(ctx: Ctx): Route<any, any>[] {
  const EntwurfBody = z.object({
    titel: z.string().trim().min(1).max(200),
    beschreibung: z.string().trim().max(300).default(""),
    bloecke: z.array(z.object({ typ: z.string().max(100), daten: z.unknown() }).strict()).max(100),
    stand: Stand,
  }).strict();
  const StilBody = z.object({
    hell: z.record(z.string().max(40), z.string().max(40)).optional(),
    dunkel: z.record(z.string().max(40), z.string().max(40)).optional(),
    layout: z.string().max(100).optional(),
    stand: Stand,
  }).strict();
  const VersionenQuery = z.object({ art: z.enum(["seite", "stil"]).default("seite"), pfad: z.string().regex(PFAD).optional() }).strict()
    .refine((q) => (q.art === "seite") === (q.pfad !== undefined), { message: "pfad nur bei art=seite (und dort Pflicht)", path: ["pfad"] });

  const aktuellerStil = async (c: PoolClient): Promise<StilInhalt | undefined> => {
    const r = await c.query("SELECT inhalt FROM versionen WHERE art = 'stil' ORDER BY id DESC LIMIT 1");
    const p = StilInhalt.safeParse(r.rows[0]?.inhalt);
    return p.success ? p.data : undefined;
  };

  return [
    {
      methode: "GET", pfad: "/api/studio/seiten", recht: "studio.bearbeiten",
      handler: async () => {
        const live = await inhalte(ctx).seiten({});
        const e = await db(ctx).tx(null, (c) => c.query<{ id: string; pfad: string; titel: string | null; abweichend: boolean }>(
          `SELECT e.id, e.pfad, e.inhalt->>'titel' AS titel,
             NOT EXISTS (SELECT 1 FROM versionen v WHERE v.art = 'seite' AND v.pfad = e.pfad AND v.inhalt = e.inhalt
                         AND v.id = (SELECT max(id) FROM versionen WHERE art = 'seite' AND pfad = e.pfad)) AS abweichend
           FROM entwuerfe e WHERE e.art = 'seite' ORDER BY e.pfad`));
        const entwurf = new Map(e.rows.map((x) => [x.pfad, x]));
        const liste = live.map((s) => ({ ...s, entwurf: entwurf.get(s.pfad)?.abweichend ?? false, entwurfId: entwurf.get(s.pfad)?.id ?? null }));
        for (const x of e.rows) {
          if (!live.some((s) => s.pfad === x.pfad)) liste.push({ pfad: x.pfad, titel: x.titel ?? x.pfad, veroeffentlicht: false, version: 0, entwurf: true, entwurfId: x.id });
        }
        return { seiten: liste.sort((a, b) => a.pfad.localeCompare(b.pfad)) };
      },
    },
    {
      methode: "GET", pfad: "/api/studio/bloecke", recht: "studio.bearbeiten",
      handler: () => inhalte(ctx).bloecke_schema({}),
    },
    {
      methode: "GET", pfad: "/api/studio/entwuerfe/:pfad", recht: "studio.bearbeiten",
      handler: async ({ params }) => {
        const pfad = pfadAus(params);
        const r = await db(ctx).tx(null, (c) => c.query<Entwurf>("SELECT * FROM entwuerfe WHERE art = 'seite' AND pfad = $1", [pfad]));
        const e = r.rows[0];
        if (e) return { id: e.id, pfad, stand: e.stand, quelle: "entwurf", ...SeiteInhalt.parse(e.inhalt) };
        const s = await inhalte(ctx).seite_lesen({ pfad });
        if (s) return { id: null, pfad, stand: 0, quelle: "inhalte", titel: s.titel, beschreibung: s.beschreibung, bloecke: s.bloecke };
        return { id: null, pfad, stand: 0, quelle: "leer", titel: "", beschreibung: "", bloecke: [] };
      },
    },
    {
      methode: "PUT", pfad: "/api/studio/entwuerfe/:pfad", recht: "studio.bearbeiten", body: EntwurfBody,
      handler: async ({ params, body, nutzer }) => {
        const pfad = pfadAus(params);
        const b = body as z.output<typeof EntwurfBody>;
        const inhalt: SeiteInhalt = { titel: b.titel, beschreibung: b.beschreibung, bloecke: b.bloecke };
        await pruefeSeite(ctx, inhalt);
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const e = await speichereEntwurf(c, "seite", pfad, inhalt, b.stand, nutzer?.id ?? null);
          await ctx.audit.log(c, { aktion: "entwurf_gespeichert", ziel: pfad, details: { stand: e.stand } });
          return { id: e.id, pfad, stand: e.stand };
        });
      },
    },
    {
      methode: "GET", pfad: "/api/studio/vorschau/:id", recht: "studio.bearbeiten",
      handler: async ({ params }) => {
        const id = idAus(params);
        const r = await db(ctx).tx(null, (c) => c.query<Entwurf>("SELECT * FROM entwuerfe WHERE id = $1", [id]));
        const e = r.rows[0];
        if (!e) throw new HttpFehler("nicht_gefunden", "Entwurf gibt es nicht");
        return { id: e.id, art: e.art, pfad: e.pfad, stand: e.stand, inhalt: e.inhalt };
      },
    },
    {
      methode: "POST", pfad: "/api/studio/freigeben/:id", recht: "studio.freigeben",
      handler: async ({ params, nutzer }) => {
        const id = idAus(params);
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<Entwurf>("SELECT * FROM entwuerfe WHERE id = $1 FOR UPDATE", [id]);
          const e = r.rows[0];
          if (!e) throw new HttpFehler("nicht_gefunden", "Entwurf gibt es nicht");
          // Noch einmal prüfen: Config oder Block-Typen können sich seit dem Speichern geändert haben.
          if (e.art === "seite") await pruefeSeite(ctx, SeiteInhalt.parse(e.inhalt));
          else pruefeStilOderWirf(ctx, StilInhalt.parse(e.inhalt));
          const version = await veroeffentliche(ctx, c, e.art, e.pfad, e.inhalt, nutzer?.id ?? null, null);
          await ctx.audit.log(c, { aktion: "freigegeben", ziel: e.pfad ?? "stil", details: { version } });
          return { version };
        });
      },
    },
    {
      methode: "GET", pfad: "/api/studio/versionen", recht: "studio.bearbeiten", query: VersionenQuery,
      handler: async ({ query }) => {
        const q = query as z.output<typeof VersionenQuery>;
        const r = await db(ctx).tx(null, (c) => c.query(
          `SELECT id::int AS id, art, pfad, freigegeben_von, freigegeben_am, aus_version::int AS aus_version
           FROM versionen WHERE art = $1 AND pfad IS NOT DISTINCT FROM $2 ORDER BY id DESC LIMIT 200`, [q.art, q.pfad ?? null]));
        return { versionen: r.rows.map((x) => ({ ...x, freigegeben_am: (x.freigegeben_am as Date).toISOString() })) };
      },
    },
    {
      methode: "POST", pfad: "/api/studio/zurueck/:version", recht: "studio.freigeben",
      handler: async ({ params, nutzer }) => {
        const nr = Versionsnummer.safeParse(params.version);
        if (!nr.success) throw new HttpFehler("nicht_gefunden", "Version gibt es nicht");
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<{ id: string; art: "seite" | "stil"; pfad: string | null; inhalt: Record<string, unknown> }>(
            "SELECT id::text AS id, art, pfad, inhalt FROM versionen WHERE id = $1", [nr.data]);
          const alt = r.rows[0];
          if (!alt) throw new HttpFehler("nicht_gefunden", "Version gibt es nicht");
          if (alt.art === "seite") await pruefeSeite(ctx, SeiteInhalt.parse(alt.inhalt));
          else pruefeStilOderWirf(ctx, StilInhalt.parse(alt.inhalt));
          const version = await veroeffentliche(ctx, c, alt.art, alt.pfad, alt.inhalt, nutzer?.id ?? null, Number(alt.id));
          // Der Entwurf folgt dem freigegebenen Stand.
          await c.query(
            `INSERT INTO entwuerfe (art, pfad, inhalt, autor_id) VALUES ($1, $2, $3, $4)
             ON CONFLICT (art, (coalesce(pfad, ''))) DO UPDATE SET inhalt = EXCLUDED.inhalt, stand = entwuerfe.stand + 1, autor_id = EXCLUDED.autor_id, geaendert = now()`,
            [alt.art, alt.pfad, JSON.stringify(alt.inhalt), nutzer?.id ?? null]);
          await ctx.audit.log(c, { aktion: "zurueckgerollt", ziel: alt.pfad ?? "stil", details: { version, aus_version: Number(alt.id) } });
          return { version };
        });
      },
    },
    {
      methode: "GET", pfad: "/api/studio/stil", recht: "studio.bearbeiten",
      handler: async () => {
        const { e, aktiv } = await db(ctx).tx(null, async (c) => ({
          e: (await c.query<Entwurf>("SELECT * FROM entwuerfe WHERE art = 'stil'")).rows[0],
          aktiv: await aktuellerStil(c),
        }));
        // Basiswerte nur der änderbaren Farben, damit die UI Kontrast live zeigen kann.
        const nur = (w: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(w).filter(([k]) => (FARBNAMEN as string[]).includes(k)));
        return {
          id: e?.id ?? null, stand: e?.stand ?? 0, inhalt: e?.inhalt ?? {}, aktiv: aktiv ?? {},
          grenzen: grenzen(ctx), basis: { hell: nur(ctx.theme.hell), dunkel: nur(ctx.theme.dunkel) },
        };
      },
    },
    {
      methode: "PUT", pfad: "/api/studio/stil", recht: "studio.bearbeiten", body: StilBody,
      handler: async ({ body, nutzer }) => {
        const { stand, ...stil } = body as z.output<typeof StilBody>;
        pruefeStilOderWirf(ctx, stil);
        return db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const e = await speichereEntwurf(c, "stil", null, stil, stand, nutzer?.id ?? null);
          await ctx.audit.log(c, { aktion: "entwurf_gespeichert", ziel: "stil", details: { stand: e.stand } });
          return { id: e.id, stand: e.stand };
        });
      },
    },
    {
      methode: "GET", pfad: "/api/studio/theme.css", oeffentlich: true,
      handler: async (a) => {
        const stil = await db(ctx).tx(null, aktuellerStil);
        const css = stilCss(stil, grenzen(ctx));
        const etag = etagVon(css);
        const kopf = { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=300", ETag: etag };
        if (a.req.headers["if-none-match"] === etag) return new Antwort(304, undefined, kopf);
        return new Antwort(200, Buffer.from(css), kopf);
      },
    },
    {
      methode: "GET", pfad: "/api/studio/stil/aktiv", oeffentlich: true,
      handler: async () => {
        const layout = aktivesLayout(await db(ctx).tx(null, aktuellerStil), grenzen(ctx));
        return layout ? { layout } : {};
      },
    },
  ];
}

export default defineModul({
  name: "studio",
  version: "0.1.0",
  zweck: "Owner-Editor: Seiten, Farben und Layout im Rahmen, Entwurf, Freigabe, Zurückrollen.",
  status: "live",
  bedarf: { ramMb: 25, cpuKerne: 0.2, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["inhalte"],
  nutzt: ["medien"],
  config: StudioConfig,
  rechte: ["studio.bearbeiten", "studio.freigeben"],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: { admin: "./ui/admin" },
  events: { sendet: { "studio.freigegeben": Freigegeben } },
  daten: [
    { tabelle: "entwuerfe", personenbezug: ["autor_id"], zweck: "Änderungsverlauf", aufbewahrung: "bis-loeschung" },
    { tabelle: "versionen", personenbezug: ["freigegeben_von"], zweck: "Änderungsverlauf", aufbewahrung: "bis-loeschung" },
  ],
  // Art. 15: nur Pfad, Art und Zeit. Der Inhalt ist Seitentext des Mandanten, keine Daten der Person.
  export: async (personId, ctx) => db(ctx).tx(null, async (c) => ({
    entwuerfe: (await c.query("SELECT art, pfad, geaendert FROM entwuerfe WHERE autor_id = $1 ORDER BY geaendert", [personId])).rows,
    versionen: (await c.query("SELECT id::int AS id, art, pfad, freigegeben_am FROM versionen WHERE freigegeben_von = $1 ORDER BY id", [personId])).rows,
  })),
  // Art. 17: Verweis auf die Person fällt weg, der Inhalt bleibt (gehört dem Mandanten). Wiederholbar.
  loeschen: async (personId, ctx) => {
    await db(ctx).tx(null, async (c) => {
      await c.query("UPDATE entwuerfe SET autor_id = NULL WHERE autor_id = $1", [personId]);
      await c.query("UPDATE versionen SET freigegeben_von = NULL WHERE freigegeben_von = $1", [personId]);
    });
  },
  smoke: async (ctx) => {
    if (ctx.db) {
      await ctx.db.tx(null, async (c) => {
        await c.query("SELECT 1 FROM entwuerfe LIMIT 1");
        await c.query("SELECT 1 FROM versionen LIMIT 1");
      });
    }
    await inhalte(ctx).bloecke_schema({});
  },
});
