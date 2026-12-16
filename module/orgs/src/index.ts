import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `orgs` (Handoff docs/kernel/module/orgs.md): Organisationen mit Mitgliedern und Care (Betreuung).
 * Idee aus skeletons/s4-community core/care (org.*, care.*), neu geschnitten, kein Code kopiert.
 * Das Konto gehört dem Kernel: Konto-IDs ohne Fremdschlüssel. Namen kommen als Snapshot aus `profil.geaendert`
 * (profil hat keinen Port). Org-Admin ist die Rolle `admin` in `mitgliedschaften`, kein Kernel-Recht.
 */

export const VERWALTEN = "orgs.verwalten";
export const ROLLEN = ["admin", "mitglied"] as const;
export type Rolle = (typeof ROLLEN)[number];

export const OrgsConfig = z.object({
  /** Betreuung (Care) an: ohne sind alle Betreuungsrouten 404. */
  care: z.boolean().default(false),
}).strict();
export type OrgsConfig = z.output<typeof OrgsConfig>;

const Uuid = z.uuid();
const Name = z.string().trim().min(2).max(100);
const Beschreibung = z.string().trim().max(2000);

export const MitgliedHinzugefuegt = z.object({ orgId: z.uuid(), nutzerId: z.uuid(), rolle: z.enum(ROLLEN) }).strict();

/** Betreuung ist aktiv, solange `ablauf` fehlt oder in der Zukunft liegt. */
const AKTIV = "(b.ablauf IS NULL OR b.ablauf > now())";

function db(ctx: ModulKontext<OrgsConfig>) {
  if (!ctx.db) throw new Error("orgs braucht eine Datenbank");
  return ctx.db;
}

function angemeldet(nutzer: Nutzer | null): Nutzer {
  if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return nutzer;
}

const keineOrg = () => new HttpFehler("nicht_gefunden", "Organisation nicht gefunden");

function care(ctx: ModulKontext<OrgsConfig>) {
  if (!ctx.config.care) throw new HttpFehler("nicht_gefunden", "Route gibt es nicht");
}

async function rolleVon(c: PoolClient, orgId: string, nutzerId: string): Promise<Rolle | null> {
  const { rows } = await c.query<{ rolle: Rolle }>("SELECT rolle FROM mitgliedschaften WHERE org_id = $1 AND user_id = $2", [orgId, nutzerId]);
  return rows[0]?.rolle ?? null;
}

/** Org-Admin verlangen. Nichtmitglied und unbekannte Org sehen gleich aus (404), einfaches Mitglied 403. */
async function adminVerlangen(c: PoolClient, orgIdRoh: string, nutzerId: string): Promise<string> {
  const id = Uuid.safeParse(orgIdRoh);
  if (!id.success) throw keineOrg();
  const rolle = await rolleVon(c, id.data, nutzerId);
  if (rolle === null) throw keineOrg();
  if (rolle !== "admin") throw new HttpFehler("verboten", "Nur Org-Admins");
  return id.data;
}

interface BetreuungZeile {
  id: string; betreuer_id: string; betreut_id: string; org_id: string | null;
  angenommen: Date | null; ablauf: Date | null; erstellt: Date;
  betreuer_name: string | null; betreut_name: string | null;
}

const BETREUUNG = `SELECT b.id, b.betreuer_id, b.betreut_id, b.org_id, b.angenommen, b.ablauf, b.erstellt,
    n1.anzeigename AS betreuer_name, n2.anzeigename AS betreut_name
  FROM betreuung b
  LEFT JOIN namen n1 ON n1.user_id = b.betreuer_id
  LEFT JOIN namen n2 ON n2.user_id = b.betreut_id`;

const betreuungAussen = (b: BetreuungZeile) => ({
  id: b.id, betreuerId: b.betreuer_id, betreuerName: b.betreuer_name, betreutId: b.betreut_id, betreutName: b.betreut_name,
  orgId: b.org_id, angenommen: b.angenommen, ablauf: b.ablauf, erstellt: b.erstellt,
});

/** Alles zur Person weg (Austritt = Zeile weg, keine Historie). Idempotent. */
async function personLoeschen(c: PoolClient, id: string) {
  await c.query("DELETE FROM mitgliedschaften WHERE user_id = $1", [id]);
  await c.query("DELETE FROM betreuung WHERE betreuer_id = $1 OR betreut_id = $1", [id]);
  await c.query("DELETE FROM namen WHERE user_id = $1", [id]);
}

export default defineModul({
  name: "orgs",
  version: "0.1.0",
  zweck: "Organisationen mit Mitgliedern und Rollen, optional Betreuung (Care).",
  status: "live",
  bedarf: { ramMb: 4, cpuKerne: 0.2, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["profil"],
  nutzt: [],
  config: OrgsConfig,
  rechte: [VERWALTEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: { seiten: "./ui/seiten", navigation: [{ label: "Organisationen", pfad: "/orgs" }] },
  events: {
    sendet: { "orgs.mitglied_hinzugefuegt": MitgliedHinzugefuegt },
    hoert: {
      // Idempotent: zweimal zugestellt löscht beim zweiten Mal nichts mehr.
      "konto.geloescht": async (d, ctx) => {
        const { id } = z.object({ id: z.uuid() }).parse(d);
        await db(ctx).tx(null, (c) => personLoeschen(c, id));
      },
      // Namens-Snapshot für Mitgliederlisten. Doppelt zugestellt ergibt dasselbe.
      "profil.geaendert": async (d, ctx) => {
        const p = z.object({ id: z.uuid(), anzeigename: z.string() }).parse(d);
        await db(ctx).tx(null, (c) => c.query(
          "INSERT INTO namen (user_id, anzeigename) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET anzeigename = EXCLUDED.anzeigename",
          [p.id, p.anzeigename]));
      },
    },
  },
  daten: [
    { tabelle: "mitgliedschaften", personenbezug: ["user_id", "rolle"], zweck: "Organisationsverwaltung", aufbewahrung: "bis-loeschung" },
    { tabelle: "betreuung", personenbezug: ["betreuer_id", "betreut_id"], zweck: "Betreuung von Personen (Care)", aufbewahrung: "bis-loeschung" },
    { tabelle: "namen", personenbezug: ["user_id", "anzeigename"], zweck: "Mitglieder und Betreute mit Namen anzeigen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => {
    const m = await c.query<{ org_id: string; name: string; rolle: Rolle; seit: Date }>(
      `SELECT m.org_id, o.name, m.rolle, m.seit FROM mitgliedschaften m JOIN organisationen o ON o.id = m.org_id
        WHERE m.user_id = $1 ORDER BY m.seit, m.org_id`, [id]);
    const b = await c.query<BetreuungZeile>(`${BETREUUNG} WHERE b.betreuer_id = $1 OR b.betreut_id = $1 ORDER BY b.erstellt, b.id`, [id]);
    const n = await c.query<{ anzeigename: string }>("SELECT anzeigename FROM namen WHERE user_id = $1", [id]);
    return {
      mitgliedschaften: m.rows.map((r) => ({ orgId: r.org_id, name: r.name, rolle: r.rolle, seit: r.seit })),
      betreuungen: b.rows.map(betreuungAussen),
      anzeigename: n.rows[0]?.anzeigename ?? null,
    };
  }),
  loeschen: async (id, ctx) => { await db(ctx).tx(id, (c) => personLoeschen(c, id)); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM organisationen LIMIT 1")); },
  routen: (ctx) => [
    {
      methode: "GET", pfad: "/api/orgs", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const n = angemeldet(nutzer);
        const { rows } = await db(ctx).tx(n.id, (c) => c.query<{ id: string; name: string; beschreibung: string | null; rolle: Rolle; mitglieder: number; betreuungen: number }>(
          `SELECT o.id, o.name, o.beschreibung, m.rolle,
                  (SELECT count(*)::int FROM mitgliedschaften x WHERE x.org_id = o.id) AS mitglieder,
                  (SELECT count(*)::int FROM betreuung b WHERE b.org_id = o.id AND ${AKTIV}) AS betreuungen
             FROM mitgliedschaften m JOIN organisationen o ON o.id = m.org_id
            WHERE m.user_id = $1 ORDER BY o.name, o.id`, [n.id]));
        return rows.map((r) => ({
          id: r.id, name: r.name, beschreibung: r.beschreibung, rolle: r.rolle, mitglieder: r.mitglieder,
          ...(ctx.config.care ? { betreuungen: r.betreuungen } : {}),
        }));
      },
    },
    {
      methode: "POST", pfad: "/api/orgs", recht: VERWALTEN,
      body: z.object({ name: Name, beschreibung: Beschreibung.optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        const n = nutzer!;
        const id = await db(ctx).tx(n.id, async (c) => {
          const { rows } = await c.query<{ id: string }>("INSERT INTO organisationen (name, beschreibung) VALUES ($1, $2) RETURNING id", [body.name, body.beschreibung ?? null]);
          const orgId = rows[0]!.id;
          await c.query("INSERT INTO mitgliedschaften (org_id, user_id, rolle) VALUES ($1, $2, 'admin')", [orgId, n.id]);
          await ctx.audit.log(c, { aktion: "org_angelegt", ziel: orgId });
          return orgId;
        });
        return new Antwort(201, { id });
      },
    },
    // Care: feste Pfade vor /api/orgs/:id (der Router bevorzugt feste Segmente).
    {
      methode: "GET", pfad: "/api/orgs/betreuung", oeffentlich: true,
      handler: async ({ nutzer }) => {
        care(ctx);
        const n = angemeldet(nutzer);
        const { rows } = await db(ctx).tx(n.id, (c) => c.query<BetreuungZeile>(
          `${BETREUUNG} WHERE (b.betreuer_id = $1 OR b.betreut_id = $1) AND ${AKTIV} ORDER BY b.erstellt, b.id`, [n.id]));
        return {
          alsBetreuer: rows.filter((r) => r.betreuer_id === n.id).map(betreuungAussen),
          alsBetreut: rows.filter((r) => r.betreut_id === n.id).map(betreuungAussen),
        };
      },
    },
    {
      methode: "POST", pfad: "/api/orgs/betreuung", oeffentlich: true,
      body: z.object({ nutzerId: Uuid, orgId: Uuid.optional(), ablauf: z.iso.datetime({ offset: true }).optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        care(ctx);
        const n = angemeldet(nutzer);
        if (body.nutzerId === n.id) throw new HttpFehler("ungueltig", "Betreuung für sich selbst gibt es nicht");
        if (body.ablauf && new Date(body.ablauf).getTime() <= Date.now()) throw new HttpFehler("ungueltig", "Ablauf liegt in der Vergangenheit");
        const id = await db(ctx).tx(n.id, async (c) => {
          if (body.orgId && (await rolleVon(c, body.orgId, n.id)) === null) throw new HttpFehler("verboten", "Nur für eigene Organisationen");
          // Abgelaufene Betreuung des Paares räumen, damit sie keine neue blockiert.
          await c.query("DELETE FROM betreuung WHERE betreuer_id = $1 AND betreut_id = $2 AND ablauf IS NOT NULL AND ablauf <= now()", [n.id, body.nutzerId]);
          const { rows } = await c.query<{ id: string }>(
            `INSERT INTO betreuung (betreuer_id, betreut_id, org_id, ablauf) VALUES ($1, $2, $3, $4)
             ON CONFLICT (betreut_id, betreuer_id) DO NOTHING RETURNING id`, [n.id, body.nutzerId, body.orgId ?? null, body.ablauf ?? null]);
          if (!rows[0]) throw new HttpFehler("konflikt", "Betreuung besteht schon");
          return rows[0].id;
        });
        return new Antwort(201, { id });
      },
    },
    {
      methode: "POST", pfad: "/api/orgs/betreuung/:id/annehmen", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        care(ctx);
        const n = angemeldet(nutzer);
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Betreuung nicht gefunden");
        await db(ctx).tx(n.id, async (c) => {
          const { rows } = await c.query<{ angenommen: Date | null }>(
            "SELECT angenommen FROM betreuung b WHERE b.id = $1 AND b.betreut_id = $2 AND " + AKTIV + " FOR UPDATE", [id.data, n.id]);
          if (!rows[0]) throw new HttpFehler("nicht_gefunden", "Betreuung nicht gefunden");
          if (rows[0].angenommen) throw new HttpFehler("konflikt", "Schon angenommen");
          await c.query("UPDATE betreuung SET angenommen = now() WHERE id = $1", [id.data]);
        });
        return { angenommen: true };
      },
    },
    {
      methode: "DELETE", pfad: "/api/orgs/betreuung/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        care(ctx);
        const n = angemeldet(nutzer);
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Betreuung nicht gefunden");
        const r = await db(ctx).tx(n.id, (c) => c.query("DELETE FROM betreuung WHERE id = $1 AND (betreuer_id = $2 OR betreut_id = $2)", [id.data, n.id]));
        if (r.rowCount === 0) throw new HttpFehler("nicht_gefunden", "Betreuung nicht gefunden");
      },
    },
    {
      methode: "GET", pfad: "/api/orgs/:id", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const n = angemeldet(nutzer);
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw keineOrg();
        return db(ctx).tx(n.id, async (c) => {
          const rolle = await rolleVon(c, id.data, n.id);
          if (rolle === null) throw keineOrg();
          const o = (await c.query<{ id: string; name: string; beschreibung: string | null; erstellt: Date }>(
            "SELECT id, name, beschreibung, erstellt FROM organisationen WHERE id = $1", [id.data])).rows[0]!;
          const m = await c.query<{ user_id: string; anzeigename: string | null; rolle: Rolle; seit: Date }>(
            `SELECT m.user_id, n.anzeigename, m.rolle, m.seit FROM mitgliedschaften m LEFT JOIN namen n ON n.user_id = m.user_id
              WHERE m.org_id = $1 ORDER BY m.seit, m.user_id`, [id.data]);
          const antwort = {
            id: o.id, name: o.name, beschreibung: o.beschreibung, erstellt: o.erstellt, rolle,
            mitglieder: m.rows.map((r) => ({ nutzerId: r.user_id, anzeigename: r.anzeigename, rolle: r.rolle, seit: r.seit })),
          };
          if (!ctx.config.care) return antwort;
          const b = await c.query<BetreuungZeile>(`${BETREUUNG} WHERE b.org_id = $1 AND ${AKTIV} ORDER BY b.erstellt, b.id`, [id.data]);
          return { ...antwort, betreuungen: b.rows.map(betreuungAussen) };
        });
      },
    },
    {
      methode: "POST", pfad: "/api/orgs/:id/mitglieder", oeffentlich: true,
      body: z.object({ nutzerId: Uuid, rolle: z.enum(ROLLEN).default("mitglied") }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const n = angemeldet(nutzer);
        await db(ctx).tx(n.id, async (c) => {
          const orgId = await adminVerlangen(c, params.id!, n.id);
          const r = await c.query("INSERT INTO mitgliedschaften (org_id, user_id, rolle) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [orgId, body.nutzerId, body.rolle]);
          if (r.rowCount === 0) throw new HttpFehler("konflikt", "Schon Mitglied");
          await ctx.events.senden(c, "orgs.mitglied_hinzugefuegt", { orgId, nutzerId: body.nutzerId, rolle: body.rolle });
          await ctx.audit.log(c, { aktion: "mitglied_hinzugefuegt", ziel: orgId, details: { nutzerId: body.nutzerId, rolle: body.rolle } });
        });
        return new Antwort(201, { nutzerId: body.nutzerId, rolle: body.rolle });
      },
    },
    {
      methode: "DELETE", pfad: "/api/orgs/:id/mitglieder/:nutzerId", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const n = angemeldet(nutzer);
        await db(ctx).tx(n.id, async (c) => {
          const orgId = await adminVerlangen(c, params.id!, n.id);
          const ziel = Uuid.safeParse(params.nutzerId);
          if (!ziel.success) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
          if (ziel.data === n.id) throw new HttpFehler("konflikt", "Sich selbst entfernen geht nicht");
          const r = await c.query("DELETE FROM mitgliedschaften WHERE org_id = $1 AND user_id = $2", [orgId, ziel.data]);
          if (r.rowCount === 0) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
          await ctx.audit.log(c, { aktion: "mitglied_entfernt", ziel: orgId, details: { nutzerId: ziel.data } });
        });
      },
    },
  ],
});
