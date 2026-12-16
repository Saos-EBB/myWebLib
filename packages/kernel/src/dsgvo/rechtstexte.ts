import { z } from "zod";
import type { PoolClient } from "pg";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import type { Route } from "../http/router";
import type { ModulKontext } from "../manifest";
import { RECHTSSEITE_CSS, rechtsseiteHtml } from "./rechtsseite";
import type { VerzeichnisEintrag } from "./verzeichnis";

/**
 * Rechtstexte mit Versionen und Zustimmung (Handoff k11 Schritt 1), Teil des Kernel-Moduls `dsgvo`.
 * Fassungen sind unveränderlich (nur INSERT). Zustimmung = Zeile in `einwilligungen` mit zweck = art und der Version;
 * eine neue AGB-Version mit `zustimmung` macht die Zustimmung wieder offen.
 * Vorbild: S4 `agb_versions` + `consent_logs` (needsConsent beim Login), webLab/legal (Dokument → Sprache → Text).
 */
export const RECHTSTEXTE_RECHT = "dsgvo.rechtstexte";
export const ARTEN = ["impressum", "datenschutz", "agb"] as const;
export type Art = (typeof ARTEN)[number];

const ArtSchema = z.enum(ARTEN);
const Version = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$/, "Version: Buchstaben, Ziffern, . _ -");
const Sprache = z.string().regex(/^[a-z]{2}$/);

export const NeuerRechtstext = z.object({
  art: ArtSchema,
  version: Version,
  sprache: Sprache,
  titel: z.string().trim().min(1).max(200),
  inhalt: z.string().trim().min(1).max(200_000),
  /** Standard: nur AGB verlangen Zustimmung. */
  zustimmung: z.boolean().optional(),
  /** Standard: jetzt. In der Zukunft = angekündigte Fassung, gilt ab dann. */
  gueltigAb: z.iso.datetime({ offset: true }).optional(),
}).strict();

type Ctx = ModulKontext<unknown>;

function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "Kernel ohne DB gestartet");
  return ctx.db;
}
function angemeldet(n: Nutzer | null): Nutzer {
  if (!n) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return n;
}

/** Je Art die gültige Version (jüngstes gueltig_ab <= jetzt). */
async function gueltige(c: PoolClient): Promise<{ art: Art; version: string; zustimmung: boolean; gueltig_ab: Date }[]> {
  return (await c.query(
    `SELECT DISTINCT ON (art) art, version, zustimmung, gueltig_ab FROM rechtstexte
      WHERE gueltig_ab <= now() ORDER BY art, gueltig_ab DESC, id DESC`)).rows;
}

/** Versionen, denen der Nutzer noch zustimmen muss: gültig, mit `zustimmung`, letzte Einwilligung nicht genau diese. */
export async function offeneZustimmungen(c: PoolClient, nutzerId: string): Promise<{ art: Art; version: string }[]> {
  const g = (await gueltige(c)).filter((v) => v.zustimmung);
  if (!g.length) return [];
  const letzte = new Map((await c.query<{ zweck: string; version: string; erteilt: boolean }>(
    `SELECT DISTINCT ON (zweck) zweck, version, erteilt FROM einwilligungen
      WHERE nutzer_id = $1 AND zweck = ANY ($2) ORDER BY zweck, id DESC`, [nutzerId, g.map((v) => v.art)])).rows.map((r) => [r.zweck, r]));
  return g.filter((v) => { const l = letzte.get(v.art); return !l || !l.erteilt || l.version !== v.version; }).map(({ art, version }) => ({ art, version }));
}

export function rechtstexteRouten(ctx: Ctx, verzeichnis: () => readonly VerzeichnisEintrag[]): Route<any, any>[] {
  return [
    {
      methode: "GET", pfad: "/dsgvo/rechtsseite.css", oeffentlich: true,
      handler: () => new Antwort(200, Buffer.from(RECHTSSEITE_CSS), { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" }),
    },
    {
      // Fertige Seite (k11 Schritt 2): /dsgvo/impressum, /dsgvo/datenschutz, /dsgvo/agb, je Sprache ?sprache=xx.
      // Ohne sprache: Deutsch, sonst die erste vorhandene. Datenschutz bekommt den Auszug aus dem Verzeichnis (Art. 30).
      methode: "GET", pfad: "/dsgvo/:art", oeffentlich: true,
      query: z.object({ sprache: Sprache.optional() }).strict(),
      handler: async ({ params, query }) => {
        const art = ArtSchema.safeParse(params.art);
        if (!art.success) throw new HttpFehler("nicht_gefunden", "Seite gibt es nicht");
        const seite = await db(ctx).tx(null, async (c) => {
          const g = (await gueltige(c)).find((v) => v.art === art.data);
          if (!g) throw new HttpFehler("nicht_gefunden", "Noch keine gültige Fassung");
          const zeilen = (await c.query<{ sprache: string; titel: string; inhalt: string }>(
            "SELECT sprache, titel, inhalt FROM rechtstexte WHERE art = $1 AND version = $2 ORDER BY sprache", [art.data, g.version])).rows;
          const sprachen = zeilen.map((z) => z.sprache);
          const gewollt = query.sprache ?? (sprachen.includes("de") ? "de" : sprachen[0]!);
          const z = zeilen.find((x) => x.sprache === gewollt);
          if (!z) throw new HttpFehler("nicht_gefunden", `Fassung ${g.version} gibt es nicht in '${gewollt}'`, { sprachen });
          return { art: art.data, version: g.version, sprache: z.sprache, titel: z.titel, inhalt: z.inhalt, gueltigAb: g.gueltig_ab, sprachen };
        });
        const html = rechtsseiteHtml({ ...seite, verzeichnis: seite.art === "datenschutz" ? verzeichnis() : undefined });
        return new Antwort(200, Buffer.from(html), {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "Content-Security-Policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          "Content-Language": seite.sprache,
        });
      },
    },
    {
      // Gültige Fassung in einer Sprache. Keine stille Rückfall-Sprache: fehlt sie, 404 mit den vorhandenen.
      methode: "GET", pfad: "/api/dsgvo/rechtstexte/:art", oeffentlich: true,
      query: z.object({ sprache: Sprache.default("de") }).strict(),
      handler: async ({ params, query }) => {
        const art = ArtSchema.safeParse(params.art);
        if (!art.success) throw new HttpFehler("nicht_gefunden", "Rechtstext gibt es nicht");
        return db(ctx).tx(null, async (c) => {
          const g = (await gueltige(c)).find((v) => v.art === art.data);
          if (!g) throw new HttpFehler("nicht_gefunden", "Noch keine gültige Fassung");
          const r = (await c.query(
            `SELECT art, version, sprache, titel, inhalt, zustimmung, gueltig_ab AS "gueltigAb" FROM rechtstexte
              WHERE art = $1 AND version = $2 AND sprache = $3`, [art.data, g.version, query.sprache])).rows[0];
          if (!r) {
            const da = (await c.query<{ sprache: string }>("SELECT sprache FROM rechtstexte WHERE art = $1 AND version = $2 ORDER BY sprache", [art.data, g.version])).rows.map((x) => x.sprache);
            throw new HttpFehler("nicht_gefunden", `Fassung ${g.version} gibt es nicht in '${query.sprache}'`, { sprachen: da });
          }
          return r;
        });
      },
    },
    {
      // Alle Fassungen (ohne Inhalt), neueste zuerst; künftige mit `kommend: true`.
      methode: "GET", pfad: "/api/dsgvo/rechtstexte/:art/versionen", oeffentlich: true,
      handler: async ({ params }) => {
        const art = ArtSchema.safeParse(params.art);
        if (!art.success) throw new HttpFehler("nicht_gefunden", "Rechtstext gibt es nicht");
        return (await db(ctx).tx(null, (c) => c.query(
          `SELECT version, zustimmung, min(gueltig_ab) AS "gueltigAb", array_agg(sprache ORDER BY sprache) AS sprachen,
                  min(gueltig_ab) > now() AS kommend
             FROM rechtstexte WHERE art = $1 GROUP BY version, zustimmung ORDER BY min(gueltig_ab) DESC, version DESC`, [art.data]))).rows;
      },
    },
    {
      // Neue Fassung oder neue Sprache einer Fassung. Weitere Sprachen erben gueltig_ab und zustimmung der ersten.
      methode: "POST", pfad: "/api/dsgvo/rechtstexte", recht: RECHTSTEXTE_RECHT, body: NeuerRechtstext,
      handler: async ({ nutzer, body }) => {
        const b = body as z.infer<typeof NeuerRechtstext>;
        return db(ctx).tx(nutzer!.id, async (c) => {
          await c.query("SELECT pg_advisory_xact_lock(hashtext('dsgvo.rechtstexte'), hashtext($1))", [b.art]);
          const da = (await c.query<{ zustimmung: boolean; gueltig_ab: Date }>(
            "SELECT zustimmung, gueltig_ab FROM rechtstexte WHERE art = $1 AND version = $2 LIMIT 1", [b.art, b.version])).rows[0];
          if (da && b.zustimmung !== undefined && b.zustimmung !== da.zustimmung) throw new HttpFehler("ungueltig", "zustimmung ist für alle Sprachen einer Version gleich");
          if (da && b.gueltigAb !== undefined && new Date(b.gueltigAb).getTime() !== da.gueltig_ab.getTime()) throw new HttpFehler("ungueltig", "gueltigAb ist für alle Sprachen einer Version gleich");
          if (!da && b.gueltigAb !== undefined && new Date(b.gueltigAb).getTime() < Date.now() - 60_000) throw new HttpFehler("ungueltig", "gueltigAb liegt in der Vergangenheit");
          const zustimmung = da?.zustimmung ?? b.zustimmung ?? b.art === "agb";
          const r = await c.query<{ id: string }>(
            `INSERT INTO rechtstexte (art, version, sprache, titel, inhalt, zustimmung, gueltig_ab)
             VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now())) ON CONFLICT (art, version, sprache) DO NOTHING RETURNING id`,
            [b.art, b.version, b.sprache, b.titel, b.inhalt, zustimmung, da?.gueltig_ab ?? b.gueltigAb ?? null]);
          if (!r.rows[0]) throw new HttpFehler("ungueltig", `Fassung ${b.art} ${b.version} (${b.sprache}) gibt es schon; Änderung = neue Version`);
          await ctx.audit.log(c, { aktion: "rechtstext_veroeffentlicht", ziel: `${b.art}@${b.version}`, details: { sprache: b.sprache, zustimmung } });
          return new Antwort(201, { art: b.art, version: b.version, sprache: b.sprache, zustimmung });
        });
      },
    },
    {
      methode: "GET", pfad: "/api/dsgvo/zustimmung", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const { id } = angemeldet(nutzer);
        return { offen: await db(ctx).tx(id, (c) => offeneZustimmungen(c, id)) };
      },
    },
    {
      // Zustimmung nur zur gerade gültigen Version, die Zustimmung verlangt.
      methode: "POST", pfad: "/api/dsgvo/zustimmung", oeffentlich: true,
      body: z.object({ art: ArtSchema, version: Version }).strict(),
      handler: async ({ nutzer, body }) => {
        const { id } = angemeldet(nutzer);
        return db(ctx).tx(id, async (c) => {
          const g = (await gueltige(c)).find((v) => v.art === body.art);
          if (!g || !g.zustimmung) throw new HttpFehler("ungueltig", "Dieser Text braucht keine Zustimmung");
          if (g.version !== body.version) throw new HttpFehler("ungueltig", `Gültig ist Version ${g.version}`, { gueltig: g.version });
          await c.query("INSERT INTO einwilligungen (nutzer_id, zweck, version, erteilt) VALUES ($1, $2, $3, true)", [id, body.art, body.version]);
          return { offen: await offeneZustimmungen(c, id) };
        });
      },
    },
  ];
}
