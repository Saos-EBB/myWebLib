import { join } from "node:path";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import type { PoolClient } from "pg";

/**
 * Modul `bewertungen` (Handoff docs/kernel/module/bewertungen.md): Produktbewertungen mit Freigabe.
 * Herkunft: skeletons/s3-shop/backend/src/modules/core/shop (shop.service.ts upsertReview/hasBought, dto/create-review.dto.ts:
 * Sterne 1-5, Text höchstens 1000, eine Bewertung je Käufer und Artikel, Drosselung 30/h). Neu gegenüber S3: Freigabe, Gast mit
 * Bestell-Token, Löschen. Keyset-Cursor nach Reusable keyset-pagination-opaker-cursor.
 * Wer gekauft hat, sagt der Port `bestellung.kauf_pruefen` (Vertrag steht in docs/kernel/verbindungen.md). Kein Import fremder Module.
 */

export const FREIGEBEN = "bewertungen.freigeben";

export const BewertungenConfig = z.object({
  /** Neue Bewertungen erst nach Freigabe anzeigen. Gilt für neue Bewertungen, bestehende Zeilen bleiben, wie sie sind. */
  freigabeVorAnzeige: z.boolean().default(true),
  /** Drosselung je Browser-Adresse und Stunde (S3: Throttle von products/:id/reviews). */
  bewertungenProStunde: z.number().int().positive().default(30),
}).strict();
export type BewertungenConfig = z.output<typeof BewertungenConfig>;

const Uuid = z.uuid();
const Token = z.string().min(1).max(200);

/** Kein Text, kein Name, keine Käufer-ID: wer mehr braucht, lädt per Route mit Recht. */
export const Eingegangen = z.object({ id: z.uuid(), produktId: z.uuid(), sterne: z.number().int().min(1).max(5), status: z.enum(["offen", "frei"]) }).strict();

// Port, den bewertungen bei `bestellung` voraussetzt.
const KaufEin = z.object({ produktId: z.uuid(), kaeufer: z.union([z.object({ konto: z.uuid() }).strict(), z.object({ token: Token }).strict()]) }).strict();
const KaufAus = z.object({ bestellungId: z.uuid().nullable() }).strict();

function db(ctx: ModulKontext<BewertungenConfig>) {
  if (!ctx.db) throw new Error("bewertungen braucht eine Datenbank");
  return ctx.db;
}

const braucheNutzer = (n: Nutzer | null): Nutzer => {
  if (!n) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return n;
};
const idPruefen = (s: string | undefined) => {
  const id = Uuid.safeParse(s);
  if (!id.success) throw new HttpFehler("nicht_gefunden", "Nicht gefunden");
  return id.data;
};

/** Opaker Cursor: base64url von `erstellt|id`. Mikrosekunden bleiben als Text erhalten. */
const CURSOR_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const cursorBauen = (z: { cursor_ts: string; id: string }) => Buffer.from(`${z.cursor_ts}|${z.id}`).toString("base64url");
function cursorLesen(s: string): { ts: string; id: string } {
  const [ts, id, rest] = Buffer.from(s, "base64url").toString("utf8").split("|");
  if (rest !== undefined || !ts || !CURSOR_TS.test(ts) || !Uuid.safeParse(id).success) throw new HttpFehler("ungueltig", "Ungültiger Cursor");
  return { ts, id: id! };
}
const TS = `to_char(erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`;

interface Zeile { id: string; produkt_id: string; user_id: string | null; anzeigename: string | null; sterne: number; text: string | null; status: "offen" | "frei"; erstellt: Date; cursor_ts: string }
const SPALTEN = `id, produkt_id, user_id, anzeigename, sterne, text, status, erstellt, ${TS}`;

/** Wer kaufen konnte: Konto (Sitzung) oder Bestell-Token. Liefert die Bestellung oder wirft 401/403. */
async function kaeuferPruefen(ctx: ModulKontext<BewertungenConfig>, produktId: string, nutzer: Nutzer | null, token: string | undefined): Promise<string> {
  const p = ctx.ports.bestellung?.kauf_pruefen;
  if (!p) throw new HttpFehler("nicht_gefunden", "Bewerten ist nicht eingerichtet");
  if (!nutzer && token === undefined) throw new HttpFehler("nicht_angemeldet", "Anmeldung oder Bestell-Token nötig");
  const r = KaufAus.parse(await p(KaufEin.parse({ produktId, kaeufer: nutzer ? { konto: nutzer.id } : { token } })));
  if (!r.bestellungId) throw new HttpFehler("verboten", "Bewerten können nur Käufer dieses Artikels");
  return r.bestellungId;
}

/** Pro Käufer und Produkt nur ein Schreibvorgang gleichzeitig (Upsert ohne doppelte Zeile). */
const lock = (c: PoolClient, produktId: string, wer: string) => c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`bewertungen:${produktId}:${wer}`]);

async function entfernen(ctx: ModulKontext<BewertungenConfig>, id: string) {
  await db(ctx).tx(null, (c) => c.query("DELETE FROM bewertungen WHERE user_id = $1", [id]));
}

const ListenQuery = z.object({ vor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();

export default defineModul({
  name: "bewertungen",
  version: "0.1.0",
  zweck: "Produktbewertungen mit Freigabe.",
  status: "live",
  bedarf: { ramMb: 35, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["katalog", "bestellung"],
  nutzt: ["moderation"],
  config: BewertungenConfig,
  laufzeit: ["freigabeVorAnzeige"],
  rechte: [FREIGEBEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    seiten: "./ui/seiten", bloecke: "./ui/bloecke", admin: "./ui/admin",
    navigation: [{ label: "Bewertungen", pfad: "/admin/bewertungen", recht: FREIGEBEN }],
  },
  events: {
    sendet: { "bewertungen.eingegangen": Eingegangen },
    hoert: {
      // Idempotent: ein zweites Mal löscht nichts mehr. Gastbewertungen (user_id NULL) bleiben.
      "konto.geloescht": async (d, ctx) => { await entfernen(ctx, z.object({ id: z.uuid() }).parse(d).id); },
    },
  },
  daten: [
    { tabelle: "bewertungen", personenbezug: ["user_id", "anzeigename", "text", "bestellung_id"], zweck: "Bewertung anzeigen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (id, ctx) => db(ctx).tx(id, async (c) => ({
    bewertungen: (await c.query(
      `SELECT id, produkt_id AS "produktId", bestellung_id AS "bestellungId", anzeigename, sterne, text, status, erstellt FROM bewertungen WHERE user_id = $1 ORDER BY erstellt, id`, [id])).rows,
  })),
  loeschen: async (id, ctx) => { await entfernen(ctx, id); },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM bewertungen LIMIT 1")); },
  routen: (ctx) => [
    {
      // Öffentlich: nur freigegebene Bewertungen, nie user_id oder bestellung_id. `meine` nur mit Sitzung (auch offen).
      methode: "GET", pfad: "/api/bewertungen/:produktId", oeffentlich: true, rate: { max: 120, fensterSek: 60 },
      query: ListenQuery,
      handler: async ({ params, query, nutzer }) => {
        const produktId = idPruefen(params.produktId);
        const cursor = query.vor ? cursorLesen(query.vor) : null;
        const betrachter = nutzer?.id ?? null;
        return db(ctx).tx(betrachter, async (c) => {
          const rows = (await c.query<Zeile>(
            `SELECT ${SPALTEN} FROM bewertungen WHERE produkt_id = $1 AND status = 'frei'
               AND ($2::timestamptz IS NULL OR (erstellt, id) < ($2::timestamptz, $3::uuid))
             ORDER BY erstellt DESC, id DESC LIMIT $4`, [produktId, cursor?.ts ?? null, cursor?.id ?? null, query.limit + 1])).rows;
          const seite = rows.slice(0, query.limit);
          const s = (await c.query<{ schnitt: string | null; anzahl: number }>(
            "SELECT round(avg(sterne), 1)::text AS schnitt, count(*)::int AS anzahl FROM bewertungen WHERE produkt_id = $1 AND status = 'frei'", [produktId])).rows[0]!;
          const meine = betrachter === null ? null : (await c.query<Zeile>(`SELECT ${SPALTEN} FROM bewertungen WHERE produkt_id = $1 AND user_id = $2`, [produktId, betrachter])).rows[0] ?? null;
          return {
            schnitt: s.schnitt === null ? null : Number(s.schnitt),
            anzahl: s.anzahl,
            bewertungen: seite.map((z) => ({ id: z.id, sterne: z.sterne, text: z.text, anzeigename: z.anzeigename, erstellt: z.erstellt, mein: z.user_id !== null && z.user_id === betrachter })),
            weiter: rows.length > query.limit ? cursorBauen(seite.at(-1)!) : null,
            meine: meine && { id: meine.id, status: meine.status, sterne: meine.sterne, text: meine.text, anzeigename: meine.anzeigename },
          };
        });
      },
    },
    {
      methode: "POST", pfad: "/api/bewertungen", oeffentlich: true, rate: { max: ctx.config.bewertungenProStunde, fensterSek: 3600 },
      body: z.object({
        produktId: z.uuid(),
        sterne: z.number().int().min(1).max(5),
        text: z.string().trim().max(1000).optional(),
        anzeigename: z.string().trim().min(1).max(40).optional(),
        bestellToken: Token.optional(),
      }).strict(),
      handler: async ({ body, nutzer }) => {
        const bestellungId = await kaeuferPruefen(ctx, body.produktId, nutzer, body.bestellToken);
        const text = body.text || null;
        const cfg = await ctx.einstellungen.lesen();
        // Ein Treffer des Wortfilters hält die Bewertung zurück, auch wenn die Freigabe aus ist (nie still abgelehnt).
        const filter = ctx.ports.moderation?.text_pruefen as ((ein: unknown) => Promise<unknown>) | undefined;
        // Geprüft wird jeder öffentlich angezeigte Freitext: Text und Anzeigename.
        let treffer = false;
        if (filter) {
          for (const feld of [text, body.anzeigename]) {
            if (feld && z.object({ treffer: z.boolean() }).strict().parse(await filter({ text: feld })).treffer) { treffer = true; break; }
          }
        }
        const status = cfg.freigabeVorAnzeige || treffer ? "offen" : "frei";
        const r = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          await lock(c, body.produktId, nutzer?.id ?? bestellungId);
          // Konto: eine Bewertung je (Produkt, Konto), Gast: je (Produkt, Bestellung). Erneut bewerten überschreibt.
          const alt = (await c.query<{ id: string }>(
            nutzer
              ? "SELECT id FROM bewertungen WHERE produkt_id = $1 AND (user_id = $2 OR bestellung_id = $3) ORDER BY (user_id = $2) DESC LIMIT 1 FOR UPDATE"
              : "SELECT id FROM bewertungen WHERE produkt_id = $1 AND bestellung_id = $3 AND $2::uuid IS NULL FOR UPDATE",
            [body.produktId, nutzer?.id ?? null, bestellungId])).rows[0];
          const werte = [body.sterne, text, body.anzeigename ?? null, status];
          const id = alt
            ? (await c.query<{ id: string }>(
              `UPDATE bewertungen SET sterne = $2, text = $3, anzeigename = $4, status = $5, user_id = COALESCE($6::uuid, user_id), geaendert = now(),
                      freigegeben_am = CASE WHEN $5 = 'frei' THEN now() ELSE NULL END WHERE id = $1 RETURNING id`,
              [alt.id, ...werte, nutzer?.id ?? null])).rows[0]!.id
            : (await c.query<{ id: string }>(
              `INSERT INTO bewertungen (produkt_id, bestellung_id, user_id, sterne, text, anzeigename, status, freigegeben_am)
               VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $7 = 'frei' THEN now() ELSE NULL END) RETURNING id`,
              [body.produktId, bestellungId, nutzer?.id ?? null, ...werte])).rows[0]!.id;
          await ctx.events.senden(c, "bewertungen.eingegangen", { id, produktId: body.produktId, sterne: body.sterne, status });
          return id;
        });
        return new Antwort(201, { id: r, status });
      },
    },
    {
      // Eigene Bewertung löschen. POST statt DELETE, damit das Bestell-Token nicht in der URL steht.
      methode: "POST", pfad: "/api/bewertungen/eigene/loeschen", oeffentlich: true, rate: { max: ctx.config.bewertungenProStunde, fensterSek: 3600 },
      body: z.object({ produktId: z.uuid(), bestellToken: Token.optional() }).strict(),
      handler: async ({ body, nutzer }) => {
        if (!nutzer && body.bestellToken === undefined) throw new HttpFehler("nicht_angemeldet", "Anmeldung oder Bestell-Token nötig");
        let bestellungId: string | null = null;
        if (!nutzer) {
          const p = ctx.ports.bestellung?.kauf_pruefen;
          bestellungId = p ? KaufAus.parse(await p(KaufEin.parse({ produktId: body.produktId, kaeufer: { token: body.bestellToken } }))).bestellungId : null;
        }
        if (!nutzer && !bestellungId) throw new HttpFehler("nicht_gefunden", "Keine Bewertung gefunden");
        const n = await db(ctx).tx(nutzer?.id ?? null, async (c) => (await c.query(
          nutzer ? "DELETE FROM bewertungen WHERE produkt_id = $1 AND user_id = $2" : "DELETE FROM bewertungen WHERE produkt_id = $1 AND bestellung_id = $2 AND user_id IS NULL",
          [body.produktId, nutzer?.id ?? bestellungId])).rowCount);
        if (!n) throw new HttpFehler("nicht_gefunden", "Keine Bewertung gefunden");
        return new Antwort(204);
      },
    },
    {
      // Offene Bewertungen für die Freigabe. Ohne user_id und bestellung_id.
      methode: "GET", pfad: "/api/bewertungen/admin", recht: FREIGEBEN,
      query: ListenQuery.extend({ status: z.enum(["offen", "frei"]).default("offen") }).strict(),
      handler: async ({ query, nutzer }) => {
        const cursor = query.vor ? cursorLesen(query.vor) : null;
        const rows = (await db(ctx).tx(nutzer?.id ?? null, (c) => c.query<Zeile>(
          `SELECT ${SPALTEN} FROM bewertungen WHERE status = $1
             AND ($2::timestamptz IS NULL OR (erstellt, id) < ($2::timestamptz, $3::uuid))
           ORDER BY erstellt DESC, id DESC LIMIT $4`, [query.status, cursor?.ts ?? null, cursor?.id ?? null, query.limit + 1]))).rows;
        const seite = rows.slice(0, query.limit);
        return {
          bewertungen: seite.map((z) => ({ id: z.id, produktId: z.produkt_id, sterne: z.sterne, text: z.text, anzeigename: z.anzeigename, erstellt: z.erstellt, status: z.status })),
          weiter: rows.length > query.limit ? cursorBauen(seite.at(-1)!) : null,
        };
      },
    },
    {
      // offen → frei. Schon frei: 200 ohne zweite Audit-Zeile.
      methode: "POST", pfad: "/api/bewertungen/:id/freigeben", recht: FREIGEBEN,
      handler: async ({ params, nutzer }) => {
        const id = idPruefen(params.id);
        await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<{ produkt_id: string }>(
            "UPDATE bewertungen SET status = 'frei', freigegeben_am = now(), geaendert = now() WHERE id = $1 AND status = 'offen' RETURNING produkt_id", [id]);
          if (r.rows[0]) { await ctx.audit.log(c, { aktion: "bewertung_freigegeben", ziel: id, details: { produktId: r.rows[0].produkt_id } }); return; }
          if (!(await c.query("SELECT 1 FROM bewertungen WHERE id = $1", [id])).rows[0]) throw new HttpFehler("nicht_gefunden", "Bewertung nicht gefunden");
        });
        return { id, status: "frei" };
      },
    },
    {
      // Ablehnen oder entfernen: gelöscht, der Grund steht im Audit.
      methode: "DELETE", pfad: "/api/bewertungen/:id", recht: FREIGEBEN,
      query: z.object({ grund: z.string().trim().min(1).max(200) }).strict(),
      handler: async ({ params, query, nutzer }) => {
        const id = idPruefen(params.id);
        await db(ctx).tx(nutzer?.id ?? null, async (c) => {
          const r = await c.query<{ produkt_id: string; status: string }>("DELETE FROM bewertungen WHERE id = $1 RETURNING produkt_id, status", [id]);
          if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Bewertung nicht gefunden");
          await ctx.audit.log(c, { aktion: "bewertung_entfernt", ziel: id, grund: query.grund, details: { produktId: r.rows[0].produkt_id, status: r.rows[0].status } });
        });
        return new Antwort(204);
      },
    },
  ],
});
