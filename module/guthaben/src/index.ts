import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `guthaben` (Handoff docs/kernel/module/guthaben.md), Schritt 1: Ledger, buchen/abbuchen, Stand, Admin-Buchung.
 * Echtes Geld: Buchungen unveränderlich, gleiche Referenz = eine Buchung, Stand nie negativ.
 * Quelle: Reusable `guthaben-ledger-idempotent`, `append-only-tabelle-per-trigger`; S4 `hidden/coin`.
 */

export const GuthabenConfig = z.object({
  /** Anzeigename der Einheit. */
  einheit: z.string().min(1).max(30).default("Coins"),
  /** Kurs: so viele Cent kostet eine Einheit (für den Kauf in Schritt 2). */
  centJeEinheit: z.number().int().positive().max(1_000_000).default(1),
}).strict();
export type GuthabenConfig = z.output<typeof GuthabenConfig>;
type Ctx = ModulKontext<GuthabenConfig>;

export const Buchung = z.object({
  userId: z.uuid(),
  /** Einheiten, positiv = gutschreiben, negativ = abbuchen. */
  betrag: z.number().int().refine((x) => x !== 0, "betrag darf nicht 0 sein").refine((x) => Math.abs(x) <= 1_000_000_000, "betrag zu groß"),
  art: z.enum(["gutschrift", "abbuchung", "kauf", "korrektur"]),
  /** Eindeutig je Vorgang, z. B. `spiel-<id>` oder `zahlung-<id>`. Gleiche Referenz = dieselbe Buchung. */
  referenz: z.string().min(1).max(200),
  grund: z.string().max(500).optional(),
}).strict();
export type Buchung = z.input<typeof Buchung>;

export interface Gebucht {
  readonly buchungId: string;
  readonly betrag: number;
  readonly stand: number;
  readonly neu: boolean;
}

/** Wirft `buche`, wenn der Stand unter 0 fiele. Nichts ist gebucht. */
export class GuthabenFehler extends Error {
  override name = "GuthabenFehler";
  constructor(readonly code: "nicht_genug" | "referenz_belegt", nachricht: string) { super(nachricht); }
}

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("guthaben braucht eine Datenbank");
  return ctx.db;
}

/**
 * Bucht in `c` (tx des Aufrufers) oder einer eigenen tx. Reihenfolge der Sperren immer Referenz → Person, darum keine
 * Verklemmung. Gleiche Referenz liefert die vorhandene Buchung (`neu: false`), mit anderer Person oder anderem Betrag
 * wirft sie. Reicht der Stand nicht, wirft GuthabenFehler `nicht_genug` vor jedem Schreiben.
 */
export async function buche(ctx: Ctx, eingabe: Buchung, c?: PoolClient): Promise<Gebucht> {
  const b = Buchung.parse(eingabe);
  const lauf = async (c: PoolClient): Promise<Gebucht> => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('guthaben:ref:' || $1))", [b.referenz]);
    const da = await c.query("SELECT id, user_id, betrag, stand FROM buchungen WHERE referenz = $1", [b.referenz]);
    if (da.rowCount) {
      const x = da.rows[0];
      if (x.user_id !== b.userId || Number(x.betrag) !== b.betrag) throw new GuthabenFehler("referenz_belegt", `Referenz ${b.referenz} gehört zu einer anderen Buchung`);
      return { buchungId: x.id, betrag: Number(x.betrag), stand: Number(x.stand), neu: false };
    }
    await c.query("SELECT pg_advisory_xact_lock(hashtext('guthaben:user:' || $1))", [b.userId]);
    const alt = Number((await c.query("SELECT stand FROM konten WHERE user_id = $1", [b.userId])).rows[0]?.stand ?? 0);
    const stand = alt + b.betrag;
    if (stand < 0) throw new GuthabenFehler("nicht_genug", `Guthaben reicht nicht (Stand ${alt}, Buchung ${b.betrag})`);
    await c.query("INSERT INTO konten (user_id, stand) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET stand = EXCLUDED.stand", [b.userId, stand]);
    const r = await c.query(
      "INSERT INTO buchungen (user_id, betrag, art, referenz, grund, stand) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [b.userId, b.betrag, b.art, b.referenz, b.grund ?? null, stand],
    );
    const buchungId = r.rows[0].id;
    await ctx.events.senden(c, "guthaben.gebucht", { buchungId, userId: b.userId, betrag: b.betrag, stand, art: b.art, referenz: b.referenz });
    return { buchungId, betrag: b.betrag, stand, neu: true };
  };
  return c ? lauf(c) : db(ctx).tx(null, lauf);
}

/** Bucht `betrag` (positiv) ab. Auch als Port `guthaben.abbuchen` (Ergebnis statt Exception). */
export async function abbuchen(ctx: Ctx, userId: string, betrag: number, referenz: string, c?: PoolClient): Promise<Gebucht> {
  if (!Number.isInteger(betrag) || betrag <= 0) throw new Error("betrag muss eine positive ganze Zahl sein");
  return buche(ctx, { userId, betrag: -betrag, art: "abbuchung", referenz }, c);
}

/** Port-Eingabe von `abbuchen` und `gutschreiben`: Betrag immer positiv, die Richtung gibt der Port vor. */
const PortEin = z.object({
  userId: z.uuid(),
  betrag: z.number().int().positive().max(1_000_000_000),
  /** Idempotenzschlüssel; Module nehmen ihren Namen als Präfix, z. B. `spiele:beef:<id>:eroeffnen:<user>`. */
  referenz: z.string().min(1).max(200),
  grund: z.string().max(500).optional(),
}).strict();
const PortAus = z.union([
  z.object({ ok: z.literal(true), buchungId: z.uuid(), stand: z.number().int(), neu: z.boolean() }),
  z.object({ ok: z.literal(false), fehler: z.enum(["nicht_genug", "referenz_belegt", "gesperrt"]) }),
]);

/** Port: bucht und meldet Fehler als Ergebnis. Eine gesperrte Person (Art. 17) bekommt keine neue Buchung; Wiederholung mit gleicher Referenz liefert die vorhandene. */
async function portBuchen(ctx: Ctx, ein: z.output<typeof PortEin>, art: "gutschrift" | "abbuchung") {
  try {
    const sperre = await db(ctx).tx(null, async (c) => {
      if ((await c.query("SELECT 1 FROM buchungen WHERE referenz = $1", [ein.referenz])).rowCount) return false;
      return !!(await c.query("SELECT 1 FROM sperren WHERE user_id = $1", [ein.userId])).rowCount;
    });
    if (sperre) return { ok: false as const, fehler: "gesperrt" as const };
    const g = await buche(ctx, { userId: ein.userId, betrag: art === "abbuchung" ? -ein.betrag : ein.betrag, art, referenz: ein.referenz, grund: ein.grund });
    return { ok: true as const, buchungId: g.buchungId, stand: g.stand, neu: g.neu };
  } catch (e) {
    if (e instanceof GuthabenFehler) return { ok: false as const, fehler: e.code };
    throw e;
  }
}

export async function stand(ctx: Ctx, userId: string, c?: PoolClient): Promise<number> {
  const q = (c: PoolClient) => c.query("SELECT stand FROM konten WHERE user_id = $1", [userId]);
  const r = c ? await q(c) : await db(ctx).tx(null, q);
  return Number(r.rows[0]?.stand ?? 0);
}

const AdminBuchung = z.object({
  userId: z.uuid(),
  betrag: z.number().int().refine((x) => x !== 0, "betrag darf nicht 0 sein"),
  grund: z.string().trim().min(3).max(500),
  /** Gegen Doppelklick; ohne: jede Anfrage eine eigene Buchung. */
  schluessel: z.string().min(1).max(150).optional(),
}).strict();

export default defineModul({
  name: "guthaben",
  version: "0.1.0",
  zweck: "Coins/Guthaben als Ledger (echtes Geld).",
  status: "live",
  bedarf: { ramMb: 11, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: GuthabenConfig,
  rechte: ["guthaben.buchen"],
  routen: (ctx) => [
    {
      // Eigener Stand und die letzten 50 Buchungen. Nur angemeldet.
      methode: "GET", pfad: "/api/guthaben", oeffentlich: true,
      handler: async (a) => {
        if (!a.nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const id = a.nutzer.id;
        return db(ctx).tx(id, async (c) => {
          const b = await c.query("SELECT id, betrag, art, grund, stand, erstellt FROM buchungen WHERE user_id = $1 ORDER BY erstellt DESC, id LIMIT 50", [id]);
          return {
            stand: await stand(ctx, id, c), einheit: ctx.config.einheit,
            buchungen: b.rows.map((x) => ({ id: x.id, betrag: Number(x.betrag), art: x.art, grund: x.grund, stand: Number(x.stand), erstellt: x.erstellt })),
          };
        });
      },
    },
    {
      // Admin: Gutschrift oder Korrektur (auch negativ, nie unter 0), mit Audit in derselben tx.
      methode: "POST", pfad: "/api/guthaben/buchung", recht: "guthaben.buchen", body: AdminBuchung,
      handler: async (a) => {
        const b = a.body as z.output<typeof AdminBuchung>;
        const referenz = `admin-${b.schluessel ?? crypto.randomUUID()}`;
        try {
          return await db(ctx).tx(a.nutzer!.id, async (c) => {
            const g = await buche(ctx, { userId: b.userId, betrag: b.betrag, art: b.betrag > 0 ? "gutschrift" : "korrektur", referenz, grund: b.grund }, c);
            if (g.neu) await ctx.audit.log(c, { aktion: "gebucht", ziel: b.userId, grund: b.grund, details: { buchungId: g.buchungId, betrag: b.betrag, stand: g.stand } });
            return g;
          });
        } catch (e) {
          if (e instanceof GuthabenFehler) throw new HttpFehler("ungueltig", e.message);
          throw e;
        }
      },
    },
  ],
  migrationen: join(__dirname, "..", "sql"),
  ui: {},
  ports: {
    // Buchen für andere Module (spiele …). Fehler sind Ergebnis, nicht Exception; gleiche Referenz = dieselbe Buchung.
    abbuchen: { ein: PortEin, aus: PortAus, fn: (ein: z.output<typeof PortEin>, ctx: Ctx) => portBuchen(ctx, ein, "abbuchung") },
    gutschreiben: { ein: PortEin, aus: PortAus, fn: (ein: z.output<typeof PortEin>, ctx: Ctx) => portBuchen(ctx, ein, "gutschrift") },
  },
  events: {
    sendet: {
      "guthaben.gebucht": z.object({ buchungId: z.uuid(), userId: z.uuid(), betrag: z.number().int(), stand: z.number().int(), art: z.string(), referenz: z.string() }).strict(),
    },
  },
  daten: [{ tabelle: "buchungen", personenbezug: ["user_id"], zweck: "Guthabenverwaltung", aufbewahrung: "gesetzlich" }],
  // Art. 15: Stand und alle Buchungen.
  export: async (personId, ctx) => {
    return db(ctx).tx(null, async (c) => {
      const b = await c.query("SELECT betrag, art, referenz, grund, stand, erstellt FROM buchungen WHERE user_id = $1 ORDER BY erstellt, id", [personId]);
      return { stand: await stand(ctx, personId, c), buchungen: b.rows.map((x) => ({ ...x, betrag: Number(x.betrag), stand: Number(x.stand) })) };
    });
  },
  // Art. 17 mit gesetzlicher Aufbewahrung: nichts löschen, nur sperren. Wiederholbar.
  loeschen: async (personId, ctx) => {
    await db(ctx).tx(null, (c) => c.query("INSERT INTO sperren (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [personId]));
  },
  smoke: async (ctx) => {
    if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM buchungen LIMIT 1"));
  },
});
