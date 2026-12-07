import { z } from "zod";
import type { PoolClient } from "pg";
import type { ModuleDb } from "../db/module-db";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import type { Route } from "../http/router";
import type { Log } from "../http/host";
import type { Audit } from "../manifest";

/**
 * Verwaltung von Nutzern und Rollen (Handoff k05 Schritt 5), Recht `konto.admin`. Nur API; die Seiten baut das Frontend.
 * Schutz vor Aussperren: die Rolle owner vergibt und nimmt nur ein Owner, der letzte Owner bleibt, Owner und man selbst
 * lassen sich nicht sperren. Eingriffe an Nutzern brauchen einen Grund; jeder Eingriff landet in derselben Transaktion
 * im Audit-Log (k07), scheitert das Schreiben, scheitert der Eingriff.
 */
export const ADMIN_RECHT = "konto.admin";
const OWNER = "owner";

export interface AdminHilfen {
  readonly db: () => ModuleDb;
  readonly alleRechte: () => ReadonlySet<string>;
  readonly hashePasswort: (pw: string) => Promise<string>;
  readonly pruefeNeuesPasswort: (pw: string) => Promise<void>;
  readonly email: z.ZodType<string>;
  readonly passwort: z.ZodType<string>;
  readonly angelegt: (c: PoolClient, id: string) => Promise<void>;
  /** Log des Moduls (ctx.log), nicht das der Anfrage. */
  readonly log: Log;
  readonly audit: Audit;
}

const Rolle = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
const Grund = z.string().trim().min(3, "Grund angeben").max(500);
const Uuid = z.object({ id: z.uuid() });

async function istOwner(c: PoolClient, id: string): Promise<boolean> {
  return (await c.query("SELECT 1 FROM nutzer_rollen WHERE nutzer_id = $1 AND rolle = $2", [id, OWNER])).rowCount === 1;
}

async function eingriff(c: PoolClient, h: AdminHilfen, admin: Nutzer, aktion: string, ziel: string, details: Record<string, unknown>, grund?: string) {
  await h.audit.log(c, { aktion, ziel, grund, details });
  h.log("info", `konto.admin: ${aktion}`, { admin: admin.id, ziel, grund, ...details });
}

export function adminRouten(h: AdminHilfen): Route<any, any>[] {
  return [
    {
      methode: "GET", pfad: "/api/konto/admin/nutzer", recht: ADMIN_RECHT,
      query: z.object({ suche: z.string().trim().max(254).optional() }).strict(),
      handler: async ({ nutzer, query }) => (await h.db().tx(nutzer!.id, (c) => c.query(
        `SELECT n.id, n.email, n.name, n.erstellt, n.gesperrt, n.gesperrt_grund AS "gesperrtGrund",
                coalesce(array_agg(nr.rolle ORDER BY nr.rolle) FILTER (WHERE nr.rolle IS NOT NULL), '{}') AS rollen,
                EXISTS (SELECT 1 FROM totp t WHERE t.nutzer_id = n.id AND t.bestaetigt IS NOT NULL) AS "zweiFaktor",
                (SELECT count(*)::int FROM passkeys p WHERE p.nutzer_id = n.id) AS passkeys
           FROM nutzer n LEFT JOIN nutzer_rollen nr ON nr.nutzer_id = n.id
          WHERE $1::text IS NULL OR n.email LIKE '%' || $1 || '%' OR n.name ILIKE '%' || $1 || '%'
          GROUP BY n.id ORDER BY n.email LIMIT 200`, [query.suche?.toLowerCase() ?? null]))).rows,
    },
    {
      methode: "POST", pfad: "/api/konto/admin/nutzer", recht: ADMIN_RECHT,
      body: z.object({ email: h.email, name: z.string().trim().max(100).default(""), passwort: h.passwort }).strict(),
      handler: async ({ nutzer, body }) => {
        const hash = await h.hashePasswort(body.passwort);
        await h.pruefeNeuesPasswort(body.passwort);
        const id = await h.db().tx(nutzer!.id, async (c) => {
          const r = await c.query<{ id: string }>(
            "INSERT INTO nutzer (email, name, passwort) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id", [body.email, body.name, hash]);
          if (!r.rows[0]) throw new HttpFehler("ungueltig", "Adresse ist schon vergeben");
          await h.angelegt(c, r.rows[0].id);
          await eingriff(c, h, nutzer!, "nutzer_angelegt", r.rows[0].id, {});
          return r.rows[0].id;
        });
        return new Antwort(201, { id });
      },
    },
    {
      methode: "PUT", pfad: "/api/konto/admin/nutzer/:id/rollen", recht: ADMIN_RECHT,
      body: z.object({ rollen: z.array(Rolle).max(50), grund: Grund }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const { id } = Uuid.parse(params);
        const neu: string[] = [...new Set<string>(body.rollen)].sort();
        await h.db().tx(nutzer!.id, async (c) => {
          // Owner-Änderungen nacheinander, damit „letzter Owner“ nicht durch zwei gleichzeitige Anfragen umgangen wird.
          await c.query("SELECT pg_advisory_xact_lock(hashtext('konto.owner'))");
          if (!(await c.query("SELECT 1 FROM nutzer WHERE id = $1", [id])).rowCount) throw new HttpFehler("nicht_gefunden", "Nutzer gibt es nicht");
          const alt = (await c.query<{ rolle: string }>("SELECT rolle FROM nutzer_rollen WHERE nutzer_id = $1", [id])).rows.map((r) => r.rolle);
          const ownerAenderung = alt.includes(OWNER) !== neu.includes(OWNER);
          if (ownerAenderung && !(await istOwner(c, nutzer!.id))) throw new HttpFehler("verboten", "Die Rolle owner vergibt und nimmt nur ein Owner");
          if (alt.includes(OWNER) && !neu.includes(OWNER)) {
            const n = (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM nutzer_rollen WHERE rolle = $1", [OWNER])).rows[0]!.n;
            if (n <= 1) throw new HttpFehler("verboten", "Der letzte Owner bleibt Owner");
          }
          const da = (await c.query<{ name: string }>("SELECT name FROM rollen WHERE name = ANY ($1)", [neu])).rows.map((r) => r.name);
          const fehlt = neu.filter((r) => !da.includes(r));
          if (fehlt.length) throw new HttpFehler("ungueltig", `Rolle gibt es nicht: ${fehlt.join(", ")}`);
          await c.query("DELETE FROM nutzer_rollen WHERE nutzer_id = $1", [id]);
          await c.query("INSERT INTO nutzer_rollen (nutzer_id, rolle) SELECT $1, unnest($2::text[])", [id, neu]);
          await eingriff(c, h, nutzer!, "rollen_geaendert", id, { alt: alt.sort(), neu }, body.grund);
        });
        return undefined;
      },
    },
    {
      methode: "POST", pfad: "/api/konto/admin/nutzer/:id/sperren", recht: ADMIN_RECHT,
      body: z.object({ grund: Grund }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const { id } = Uuid.parse(params);
        if (id === nutzer!.id) throw new HttpFehler("verboten", "Sich selbst sperren geht nicht");
        await h.db().tx(nutzer!.id, async (c) => {
          await c.query("SELECT pg_advisory_xact_lock(hashtext('konto.owner'))");
          if (await istOwner(c, id)) throw new HttpFehler("verboten", "Ein Owner lässt sich nicht sperren");
          const r = await c.query("UPDATE nutzer SET gesperrt = now(), gesperrt_grund = $2 WHERE id = $1", [id, body.grund]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Nutzer gibt es nicht");
          // Sofort abmelden, überall.
          await c.query("DELETE FROM sitzungen WHERE nutzer_id = $1", [id]);
          await c.query("DELETE FROM anmelde_tickets WHERE nutzer_id = $1", [id]);
          await eingriff(c, h, nutzer!, "gesperrt", id, {}, body.grund);
        });
        return undefined;
      },
    },
    {
      methode: "POST", pfad: "/api/konto/admin/nutzer/:id/entsperren", recht: ADMIN_RECHT,
      body: z.object({ grund: Grund }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const { id } = Uuid.parse(params);
        await h.db().tx(nutzer!.id, async (c) => {
          const r = await c.query("UPDATE nutzer SET gesperrt = NULL, gesperrt_grund = NULL WHERE id = $1", [id]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Nutzer gibt es nicht");
          await eingriff(c, h, nutzer!, "entsperrt", id, {}, body.grund);
        });
        return undefined;
      },
    },
    {
      methode: "GET", pfad: "/api/konto/admin/rollen", recht: ADMIN_RECHT,
      handler: async ({ nutzer }) => ({
        rollen: (await h.db().tx(nutzer!.id, (c) => c.query(
          `SELECT r.name, r.rechte, (SELECT count(*)::int FROM nutzer_rollen nr WHERE nr.rolle = r.name) AS nutzer
             FROM rollen r ORDER BY r.name`))).rows,
        // Was sich vergeben lässt: alle Rechte der aktiven Module.
        rechte: [...h.alleRechte()].sort(),
      }),
    },
    {
      methode: "PUT", pfad: "/api/konto/admin/rollen/:name", recht: ADMIN_RECHT,
      body: z.object({ rechte: z.array(z.string()).max(500) }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const name = Rolle.parse(params.name);
        if (name === OWNER) throw new HttpFehler("verboten", "owner hat immer alle Rechte");
        const alle = h.alleRechte();
        const unbekannt = (body.rechte as string[]).filter((r) => !alle.has(r));
        if (unbekannt.length) throw new HttpFehler("ungueltig", `Recht gibt es nicht: ${unbekannt.join(", ")}`);
        const rechte = [...new Set(body.rechte)].sort();
        await h.db().tx(nutzer!.id, async (c) => {
          await c.query("INSERT INTO rollen (name, rechte) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET rechte = excluded.rechte", [name, rechte]);
          await eingriff(c, h, nutzer!, "rolle_gesetzt", name, { rechte });
        });
        return undefined;
      },
    },
    {
      methode: "DELETE", pfad: "/api/konto/admin/rollen/:name", recht: ADMIN_RECHT,
      handler: async ({ nutzer, params }) => {
        const name = Rolle.parse(params.name);
        if (name === OWNER) throw new HttpFehler("verboten", "owner bleibt");
        await h.db().tx(nutzer!.id, async (c) => {
          const r = await c.query("DELETE FROM rollen WHERE name = $1", [name]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Rolle gibt es nicht");
          await eingriff(c, h, nutzer!, "rolle_geloescht", name, {});
        });
        return undefined;
      },
    },
  ];
}
