import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `reklamation`: Reklamationsfälle zu Bestellungen, Erstattung anstoßen (docs/kernel/module/reklamation.md).
 * Herkunft: Zuschnitt aus skeletons/s3-shop/backend/src/modules/core/shop (shop-cases.service: eine offene Meldung je Bestellung,
 * Gründe, Verlauf mit internen Notizen, Abschluss mit Ergebnis; shop-refund.service: nur einmal erstatten, höchstens der offene Rest).
 * Statuswechsel nur entlang der Tabelle `uebergaenge` (Trigger in der DB, dazu bedingtes UPDATE im Code; Reusable
 * sql-guarded-statusuebergang). Das Bestell-Token prüft nur `bestellung` (Port `fuer_reklamation`, Vertrag in docs/kernel/verbindungen.md),
 * erstattet wird in `zahlung` (Event `reklamation.erstattung_angefordert`). Kein Import fremder Module.
 */

export const BEARBEITEN = "reklamation.bearbeiten";
const GRUENDE = ["nicht_erhalten", "falscher_artikel", "beschaedigt", "falsche_groesse", "sonstiges"] as const;
const STATI = ["offen", "erstattung_angefordert", "erstattet", "abgeschlossen"] as const;
/** Ein Fall ist „offen“ (eine Meldung je Bestellung), solange er nicht erstattet oder abgeschlossen ist. */
const OFFEN = ["offen", "erstattung_angefordert"] as const;
const MAX_FOTOS = 5;
/** Eine Meldung für alles, was der Token nicht hergibt: kein Abklopfen von Bestellungen und Fällen. */
const NICHT_GEFUNDEN = "Nicht gefunden oder der Link ist abgelaufen";

export const ReklamationConfig = z.object({
  /** Saos-/Mandantenwert (Reklamationsfrist in Tagen ab Versand, sonst ab Zahlung). `null` = nicht eingerichtet, Anlegen antwortet 409. */
  fristTage: z.number().int().min(1).max(3650).nullable().default(null),
  /**
   * Bezugspunkt der Frist (U-s3b). `versand_sonst_zahlung` (fehlt = dieser Wert): ab Versand, bis dahin ab Zahlung.
   * `versand`: nur ab Versand; vor dem Versand gibt es kein Fristende (Reklamation möglich, `fristBis` null). „Ab Zustellung“ gibt es nicht:
   * `bestellung` kennt keinen Zustell-Zeitpunkt.
   */
  fristAb: z.enum(["versand", "versand_sonst_zahlung"]).optional(),
  /** Drosselung je IP und Minute: `schreibenMax` für melden und antworten, `leseMax` für ansehen. */
  rate: z.object({ schreibenMax: z.number().int().min(1).max(10_000).default(10), leseMax: z.number().int().min(1).max(10_000).default(60) }).strict().prefault({}),
}).strict();
export type ReklamationConfig = z.output<typeof ReklamationConfig>;
type Ctx = ModulKontext<ReklamationConfig>;

const Uuid = z.uuid();
const Eroeffnet = z.object({ id: Uuid, bestellungId: Uuid, grund: z.enum(GRUENDE) }).strict();
/** Vertrag von `zahlung` (ErstattungAngefordert): `schluessel` = Fall-ID, `grund` fester Text ohne Personendaten. */
const ErstattungAngefordert = z.object({
  referenz: z.string().min(1).max(200), betragCent: z.number().int().positive(), grund: z.string().min(1).max(500), schluessel: z.string().min(1).max(150),
}).strict();

// Port `bestellung.fuer_reklamation` (Vertrag von reklamation, docs/kernel/verbindungen.md)
const PortEin = z.union([z.object({ token: z.string().min(1).max(200) }).strict(), z.object({ id: Uuid }).strict()]);
const PortAus = z.object({
  bestellung: z.object({
    id: Uuid, nutzerId: Uuid.nullable(), status: z.enum(["offen", "bezahlt", "versendet", "verfallen", "erstattet"]), waehrung: z.string().length(3),
    gesamtCent: z.number().int(), erstattetCent: z.number().int(), bezahltAm: z.iso.datetime({ offset: true }).nullable(), versendetAm: z.iso.datetime({ offset: true }).nullable(),
    name: z.string().nullable(), email: z.string().nullable(), zahlungReferenz: z.string().min(1).max(200),
  }).nullable(),
});
type Best = NonNullable<z.output<typeof PortAus>["bestellung"]>;

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("reklamation braucht eine Datenbank");
  return ctx.db;
}
const idPruefen = (s: string | undefined, was = NICHT_GEFUNDEN) => {
  const id = Uuid.safeParse(s);
  if (!id.success) throw new HttpFehler("nicht_gefunden", was);
  return id.data;
};

/** Die Bestellung zum Token oder zur ID; kein Treffer (falsch, abgelaufen, gesperrt, unbekannt) ist 404 für Token und `null` für die ID. */
async function ladeBestellung(ctx: Ctx, ein: z.input<typeof PortEin>): Promise<Best | null> {
  const p = ctx.ports.bestellung?.fuer_reklamation;
  if (!p) throw new HttpFehler("nicht_gefunden", "Reklamationen sind nicht eingerichtet");
  return PortAus.parse(await p(PortEin.parse(ein))).bestellung;
}
const ladeViaToken = async (ctx: Ctx, token: string): Promise<Best> => {
  const b = await ladeBestellung(ctx, { token });
  if (!b) throw new HttpFehler("nicht_gefunden", NICHT_GEFUNDEN);
  return b;
};

/** Beginn der Frist: Versand, sonst (außer `fristAb: "versand"`) Zahlung (Gewährleistung ginge ab Übergabe, `bestellung` kennt nur diese beiden Zeitpunkte). */
function fristEnde(b: Best, tage: number | null, ab0: ReklamationConfig["fristAb"] = "versand_sonst_zahlung"): Date | null {
  const ab = ab0 === "versand" ? b.versendetAm : b.versendetAm ?? b.bezahltAm;
  if (tage === null || !ab) return null;
  return new Date(new Date(ab).getTime() + tage * 86_400_000);
}
const reklamierbar = (b: Best) => (b.status === "bezahlt" || b.status === "versendet") && b.gesamtCent - b.erstattetCent > 0;

const bildAus = (id: string, varianten: readonly string[]) => ({ id, varianten: Object.fromEntries(varianten.map((v) => [v, `/medien/${id}/${v}`])) });
async function fotosVon(c: PoolClient, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, string[]>();
  const { rows } = await c.query<{ id: string; varianten: string[] }>("SELECT id, varianten FROM medien WHERE id = ANY($1::uuid[])", [ids]);
  return new Map(rows.map((r) => [r.id, r.varianten]));
}
const fotoListe = (ids: readonly string[], m: Map<string, string[]>) => ids.filter((i) => m.has(i)).map((i) => bildAus(i, m.get(i)!));

interface FallZeile {
  id: string; bestellung_id: string; status: (typeof STATI)[number]; grund: (typeof GRUENDE)[number]; beschreibung: string; fotos: string[]; waehrung: string;
  erstattung_cent: number | null; erstattung_notiz: string | null; erstattet_cent: number | null; ergebnis: string | null; erstellt: Date;
  name: string | null; email: string | null; gesperrt_am: Date | null; angefordert_am: Date | null; erstattet_am: Date | null; abgeschlossen_am: Date | null;
}
const FALL = "id, bestellung_id, status, grund, beschreibung, fotos, waehrung, erstattung_cent, erstattung_notiz, erstattet_cent, ergebnis, erstellt, name, email, gesperrt_am, angefordert_am, erstattet_am, abgeschlossen_am";
interface NachrichtZeile { fall_id: string; von: "kundin" | "team"; text: string; intern: boolean; erstellt: Date }
const nachrichtenVon = async (c: PoolClient, fallIds: readonly string[], mitIntern: boolean) =>
  (await c.query<NachrichtZeile>(
    `SELECT fall_id, von, text, intern, erstellt FROM nachrichten WHERE fall_id = ANY($1::uuid[]) ${mitIntern ? "" : "AND NOT intern"} ORDER BY erstellt, id`, [fallIds])).rows;

const TokenBody = z.object({ token: z.string().min(1).max(200) }).strict();
const MeldenBody = z.object({
  token: z.string().min(1).max(200),
  grund: z.enum(GRUENDE),
  beschreibung: z.string().trim().min(10).max(2000),
  fotos: z.array(Uuid).max(MAX_FOTOS).refine((a) => new Set(a).size === a.length, "Fotos doppelt").default([]),
}).strict();
const AntwortBody = z.object({ token: z.string().min(1).max(200), fallId: Uuid, text: z.string().trim().min(1).max(2000) }).strict();
const NachrichtBody = z.object({ text: z.string().trim().min(1).max(2000), intern: z.boolean().default(false) }).strict();
const ErstattenBody = z.object({ betragCent: z.number().int().min(1).max(100_000_000), notiz: z.string().trim().min(1).max(500).optional() }).strict();
const AbschliessenBody = z.object({ ergebnis: z.string().trim().min(5).max(1000) }).strict();
const ListeQuery = z.object({
  status: z.enum(STATI).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  nach: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/).optional(),
}).strict();

const FALL_ID = /^reklamation-([0-9a-f-]{36})$/;

/** Hörer `zahlung.erstattet`: nur die eigene Quelle und ein Schlüssel `reklamation-<fallId>`; idempotent über `erstattet_am`. */
async function zahlungErstattet(daten: unknown, ctx: Ctx): Promise<void> {
  const d = z.object({ betragCent: z.number().int().positive(), schluessel: z.string(), quelle: z.string() }).safeParse(daten);
  if (!d.success || d.data.quelle !== "reklamation") return;
  const id = Uuid.safeParse(FALL_ID.exec(d.data.schluessel)?.[1]);
  if (!id.success) return;
  await db(ctx).tx(null, async (c) => {
    const f = (await c.query<{ status: string; erstattet_am: Date | null }>("SELECT status, erstattet_am FROM faelle WHERE id = $1 FOR UPDATE", [id.data])).rows[0];
    if (!f) { ctx.log("warn", "reklamation: Erstattung zu unbekanntem Fall", { fallId: id.data }); return; }
    if (f.erstattet_am !== null) return;
    await c.query(
      `UPDATE faelle SET erstattet_cent = $2, erstattet_am = now(), geaendert = now(),
              status = CASE WHEN status = 'erstattung_angefordert' THEN 'erstattet' ELSE status END WHERE id = $1`, [id.data, d.data.betragCent]);
    await ctx.audit.log(c, { aktion: "erstattet", ziel: id.data, details: { betragCent: d.data.betragCent } });
  });
}

export default defineModul({
  name: "reklamation",
  version: "0.2.0",
  zweck: "Reklamationsfälle zu Bestellungen, Erstattung anstoßen.",
  status: "live",
  bedarf: { ramMb: 42, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["bestellung"],
  nutzt: ["medien"],
  config: ReklamationConfig,
  rechte: [BEARBEITEN],
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    seiten: "./ui/seiten",
    admin: "./ui/admin",
    // Keine öffentliche Navigation: die Seite braucht den Bestell-Link mit Token.
    navigation: [{ label: "Reklamationen", pfad: "/admin/reklamation", recht: BEARBEITEN }],
  },
  events: {
    sendet: { "reklamation.eroeffnet": Eroeffnet, "reklamation.erstattung_angefordert": ErstattungAngefordert },
    // Alle idempotent: zweimal zugestellt ergibt denselben Zustand.
    hoert: {
      "zahlung.erstattet": (d, ctx) => zahlungErstattet(d, ctx as Ctx),
      "medien.hochgeladen": async (d, ctx) => {
        const m = z.object({ id: Uuid, besitzer: Uuid, varianten: z.array(z.string()) }).parse(d);
        await db(ctx as Ctx).tx(null, (c) => c.query("INSERT INTO medien (id, besitzer, varianten) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING", [m.id, m.besitzer, m.varianten]));
      },
      "medien.geloescht": async (d, ctx) => {
        const m = z.object({ id: Uuid, besitzer: Uuid }).parse(d);
        await db(ctx as Ctx).tx(null, async (c) => {
          await c.query("DELETE FROM medien WHERE id = $1", [m.id]);
          await c.query("UPDATE faelle SET fotos = array_remove(fotos, $1::uuid) WHERE $1::uuid = ANY(fotos)", [m.id]);
        });
      },
    },
  },
  daten: [
    {
      tabelle: "faelle", personenbezug: ["nutzer_id", "name", "email", "beschreibung", "fotos (medien-ID)"], zweck: "Gewährleistung",
      // Frist mit Rechtsquelle ist offen (RECHTLICH OFFEN): bis dahin sperren statt löschen, kein Löschjob.
      aufbewahrung: "gesetzlich",
    },
    { tabelle: "nachrichten", personenbezug: ["autor_id", "text"], zweck: "Gewährleistung", aufbewahrung: "gesetzlich" },
    { tabelle: "medien", personenbezug: ["besitzer"], zweck: "Fotos zum Fall zuordnen (Kopie aus medien)", aufbewahrung: "bis-loeschung" },
  ],
  // Art. 15: eigene Fälle samt Nachrichten (ohne interne Notizen) und Foto-IDs.
  export: async (personId, ctx) => db(ctx as Ctx).tx(null, async (c) => {
    const { rows } = await c.query<FallZeile>(`SELECT ${FALL} FROM faelle WHERE nutzer_id = $1 ORDER BY erstellt, id`, [personId]);
    const n = await nachrichtenVon(c, rows.map((r) => r.id), false);
    return {
      faelle: rows.map((f) => ({
        id: f.id, bestellungId: f.bestellung_id, grund: f.grund, status: f.status, beschreibung: f.beschreibung, name: f.name, email: f.email, erstellt: f.erstellt.toISOString(),
        fotos: f.fotos, erstattetCent: f.erstattet_cent, ergebnis: f.ergebnis,
        nachrichten: n.filter((x) => x.fall_id === f.id).map((x) => ({ von: x.von, text: x.text, erstellt: x.erstellt.toISOString() })),
      })),
    };
  }),
  // Art. 17, wiederholbar: sperren und vom Konto lösen, die Fälle bleiben bis zur gesetzlichen Frist.
  loeschen: async (personId, ctx) => {
    await db(ctx as Ctx).tx(null, async (c) => {
      await c.query("UPDATE faelle SET gesperrt_am = COALESCE(gesperrt_am, now()), nutzer_id = NULL, fotos = '{}', geaendert = now() WHERE nutzer_id = $1", [personId]);
      await c.query("UPDATE nachrichten SET autor_id = NULL WHERE autor_id = $1", [personId]);
      await c.query("DELETE FROM medien WHERE besitzer = $1", [personId]);
    });
  },
  smoke: async (ctx) => {
    await ctx.db?.tx(null, async (c) => {
      await c.query("SELECT 1 FROM faelle LIMIT 1");
      await c.query("SELECT 1 FROM nachrichten LIMIT 1");
      await c.query("SELECT 1 FROM medien LIMIT 1");
    });
  },
  routen: (ctx) => {
    const rateSchreiben = { max: ctx.config.rate.schreibenMax, fensterSek: 60 };
    const rateLesen = { max: ctx.config.rate.leseMax, fensterSek: 60 };
    return [
      {
        // Token im Body statt im Pfad: der Kernel schreibt den Pfad bei Fehlern ins Log.
        methode: "POST", pfad: "/api/reklamation", oeffentlich: true, rate: rateSchreiben, body: MeldenBody,
        handler: async ({ body, nutzer }) => {
          const tage = ctx.config.fristTage;
          if (tage === null) throw new HttpFehler("konflikt", "Reklamationen sind noch nicht eingerichtet", { grund: "nicht_eingerichtet" });
          const b = await ladeViaToken(ctx, body.token);
          if (!reklamierbar(b)) throw new HttpFehler("konflikt", "Zu dieser Bestellung kann keine Reklamation angelegt werden", { grund: "nicht_reklamierbar" });
          const ende = fristEnde(b, tage, ctx.config.fristAb);
          if (ende && ende.getTime() < Date.now()) throw new HttpFehler("konflikt", "Die Frist für Reklamationen ist abgelaufen", { grund: "frist_abgelaufen" });
          if (body.fotos.length > 0 && !nutzer) throw new HttpFehler("ungueltig", "Fotos lassen sich nur mit Anmeldung anhängen");
          const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
            if (body.fotos.length > 0) {
              const eigene = (await c.query("SELECT 1 FROM medien WHERE id = ANY($1::uuid[]) AND besitzer = $2", [body.fotos, nutzer!.id])).rowCount;
              if (eigene !== body.fotos.length) throw new HttpFehler("ungueltig", "Ein Foto gehört nicht zu dir oder gibt es nicht mehr");
            }
            const neu = (await c.query<{ id: string }>(
              `INSERT INTO faelle (bestellung_id, nutzer_id, grund, name, email, beschreibung, fotos, waehrung) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
               ON CONFLICT (bestellung_id) WHERE status IN ('offen', 'erstattung_angefordert') DO NOTHING RETURNING id`,
              [b.id, nutzer?.id ?? b.nutzerId, body.grund, b.name, b.email, body.beschreibung, body.fotos, b.waehrung])).rows[0];
            if (!neu) {
              const da = (await c.query<{ id: string; gesperrt_am: Date | null }>("SELECT id, gesperrt_am FROM faelle WHERE bestellung_id = $1 AND status = ANY($2::text[])", [b.id, OFFEN])).rows[0];
              throw new HttpFehler("konflikt", "Zu dieser Bestellung gibt es schon eine offene Reklamation", { grund: "schon_offen", ...(da && !da.gesperrt_am ? { fallId: da.id } : {}) });
            }
            await ctx.events.senden(c, "reklamation.eroeffnet", { id: neu.id, bestellungId: b.id, grund: body.grund });
            await ctx.audit.log(c, { aktion: "eroeffnet", ziel: neu.id, details: { bestellungId: b.id, grund: body.grund } });
            return neu.id;
          });
          return new Antwort(201, { id });
        },
      },
      {
        methode: "POST", pfad: "/api/reklamation/ansehen", oeffentlich: true, rate: rateLesen, body: TokenBody,
        handler: async ({ body }) => {
          const b = await ladeViaToken(ctx, body.token);
          return db(ctx).tx(null, async (c) => {
            const faelle = (await c.query<FallZeile>(`SELECT ${FALL} FROM faelle WHERE bestellung_id = $1 AND gesperrt_am IS NULL ORDER BY erstellt, id`, [b.id])).rows;
            const n = await nachrichtenVon(c, faelle.map((f) => f.id), false);
            const medien = await fotosVon(c, faelle.flatMap((f) => f.fotos));
            return {
              bestellung: { id: b.id, status: b.status, gesamtCent: b.gesamtCent, erstattetCent: b.erstattetCent, waehrung: b.waehrung },
              fristBis: fristEnde(b, ctx.config.fristTage, ctx.config.fristAb)?.toISOString() ?? null,
              faelle: faelle.map((f) => ({
                id: f.id, grund: f.grund, status: f.status, beschreibung: f.beschreibung, fotos: fotoListe(f.fotos, medien), erstellt: f.erstellt.toISOString(),
                ergebnis: f.ergebnis, erstattetCent: f.erstattet_cent,
                nachrichten: n.filter((x) => x.fall_id === f.id).map((x) => ({ von: x.von, text: x.text, erstellt: x.erstellt.toISOString() })),
              })),
            };
          });
        },
      },
      {
        methode: "POST", pfad: "/api/reklamation/antworten", oeffentlich: true, rate: rateSchreiben, body: AntwortBody,
        handler: async ({ body, nutzer }) => {
          const b = await ladeViaToken(ctx, body.token);
          const id = await db(ctx).tx(nutzer?.id ?? null, async (c) => {
            // Der Fall muss zur Bestellung des Tokens gehören, sonst dieselbe 404 wie bei falschem Token.
            const f = (await c.query<{ status: string }>("SELECT status FROM faelle WHERE id = $1 AND bestellung_id = $2 AND gesperrt_am IS NULL FOR UPDATE", [body.fallId, b.id])).rows[0];
            if (!f) throw new HttpFehler("nicht_gefunden", NICHT_GEFUNDEN);
            if (f.status === "abgeschlossen") throw new HttpFehler("konflikt", "Der Fall ist abgeschlossen", { grund: "abgeschlossen" });
            const n = (await c.query<{ id: string }>("INSERT INTO nachrichten (fall_id, von, autor_id, text) VALUES ($1, 'kundin', $2, $3) RETURNING id", [body.fallId, nutzer?.id ?? null, body.text])).rows[0]!;
            await c.query("UPDATE faelle SET geaendert = now() WHERE id = $1", [body.fallId]);
            return n.id;
          });
          return new Antwort(201, { id });
        },
      },
      {
        methode: "GET", pfad: "/api/reklamation", recht: BEARBEITEN, query: ListeQuery,
        handler: async ({ query, nutzer }) => {
          let cursor: [string, string] | null = null;
          if (query.nach) {
            try {
              const j = z.tuple([z.string().max(40), Uuid]).parse(JSON.parse(Buffer.from(query.nach, "base64url").toString("utf8")));
              cursor = [j[0], j[1]];
            } catch { throw new HttpFehler("ungueltig", "nach ist kein gültiger Cursor"); }
          }
          const werte: unknown[] = [query.status ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1];
          const { rows } = await db(ctx).tx(nutzer?.id ?? null, (c) => c.query<FallZeile & { ts: string; anzahl: number }>(
            `SELECT f.id, f.bestellung_id, f.status, f.grund, f.name, f.erstellt, to_char(f.erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts,
                    (SELECT count(*)::int FROM nachrichten n WHERE n.fall_id = f.id) AS anzahl
               FROM faelle f
              WHERE ($1::text IS NULL AND f.status <> 'abgeschlossen' OR f.status = $1::text)
                AND ($2::timestamptz IS NULL OR (f.erstellt, f.id) < ($2::timestamptz, $3::uuid))
              ORDER BY f.erstellt DESC, f.id DESC LIMIT $4`, werte));
          const seite = rows.slice(0, query.limit);
          const letzte = seite.at(-1);
          return {
            faelle: seite.map((f) => ({ id: f.id, bestellungId: f.bestellung_id, status: f.status, grund: f.grund, erstellt: f.erstellt.toISOString(), name: f.name, anzahlNachrichten: f.anzahl })),
            weiter: rows.length > query.limit && letzte ? Buffer.from(JSON.stringify([letzte.ts, letzte.id])).toString("base64url") : null,
          };
        },
      },
      {
        // Fester Pfad `admin` vor dem Parameter (wie bestellung).
        methode: "GET", pfad: "/api/reklamation/admin/:id", recht: BEARBEITEN,
        handler: async ({ params, nutzer }) => {
          const id = idPruefen(params.id, "Fall nicht gefunden");
          return db(ctx).tx(nutzer?.id ?? null, async (c) => {
            const f = (await c.query<FallZeile>(`SELECT ${FALL} FROM faelle WHERE id = $1`, [id])).rows[0];
            if (!f) throw new HttpFehler("nicht_gefunden", "Fall nicht gefunden");
            const n = await nachrichtenVon(c, [id], true);
            const medien = await fotosVon(c, f.fotos);
            return {
              id: f.id, bestellungId: f.bestellung_id, status: f.status, grund: f.grund, beschreibung: f.beschreibung, name: f.name, email: f.email, waehrung: f.waehrung.trim(),
              fotos: fotoListe(f.fotos, medien), erstellt: f.erstellt.toISOString(), gesperrt: f.gesperrt_am !== null,
              erstattungCent: f.erstattung_cent, erstattungNotiz: f.erstattung_notiz, erstattetCent: f.erstattet_cent, ergebnis: f.ergebnis,
              angefordertAm: f.angefordert_am?.toISOString() ?? null, erstattetAm: f.erstattet_am?.toISOString() ?? null, abgeschlossenAm: f.abgeschlossen_am?.toISOString() ?? null,
              nachrichten: n.map((x) => ({ von: x.von, text: x.text, intern: x.intern, erstellt: x.erstellt.toISOString() })),
            };
          });
        },
      },
      {
        // Keine Audit-Zeile je Nachricht: der Verlauf steht in der Tabelle.
        methode: "POST", pfad: "/api/reklamation/:id/nachricht", recht: BEARBEITEN, body: NachrichtBody,
        handler: async ({ params, body, nutzer }) => {
          const id = idPruefen(params.id, "Fall nicht gefunden");
          const nid = await db(ctx).tx(nutzer!.id, async (c) => {
            const f = (await c.query<{ status: string }>("SELECT status FROM faelle WHERE id = $1 FOR UPDATE", [id])).rows[0];
            if (!f) throw new HttpFehler("nicht_gefunden", "Fall nicht gefunden");
            if (f.status === "abgeschlossen") throw new HttpFehler("konflikt", "Der Fall ist abgeschlossen", { grund: "abgeschlossen" });
            const n = (await c.query<{ id: string }>("INSERT INTO nachrichten (fall_id, von, autor_id, text, intern) VALUES ($1, 'team', $2, $3, $4) RETURNING id", [id, nutzer!.id, body.text, body.intern])).rows[0]!;
            await c.query("UPDATE faelle SET geaendert = now() WHERE id = $1", [id]);
            return n.id;
          });
          return new Antwort(201, { id: nid });
        },
      },
      {
        // Erstattet nicht selbst: das Event geht an `zahlung`, die meldet `zahlung.erstattet` zurück.
        methode: "POST", pfad: "/api/reklamation/:id/erstatten", recht: BEARBEITEN, body: ErstattenBody,
        handler: async ({ params, body, nutzer }) => {
          const id = idPruefen(params.id, "Fall nicht gefunden");
          const f = (await db(ctx).tx(nutzer!.id, (c) => c.query<{ bestellung_id: string; status: string; erstattung_cent: number | null }>("SELECT bestellung_id, status, erstattung_cent FROM faelle WHERE id = $1", [id]))).rows[0];
          if (!f) throw new HttpFehler("nicht_gefunden", "Fall nicht gefunden");
          if (f.erstattung_cent !== null) throw new HttpFehler("konflikt", "Für diesen Fall wurde schon eine Erstattung angefordert", { grund: "schon_erstattet" });
          if (f.status !== "offen") throw new HttpFehler("konflikt", "Der Fall ist abgeschlossen", { grund: "abgeschlossen" });
          const b = await ladeBestellung(ctx, { id: f.bestellung_id });
          if (!b || !reklamierbar(b)) throw new HttpFehler("konflikt", "Zu dieser Bestellung ist keine Erstattung möglich", { grund: "nicht_reklamierbar" });
          const rest = b.gesamtCent - b.erstattetCent;
          if (body.betragCent > rest) throw new HttpFehler("ungueltig", "Der Betrag ist höher als der noch nicht erstattete Rest", { hoechstens: rest });
          await db(ctx).tx(nutzer!.id, async (c) => {
            // Bedingtes UPDATE (sql-guarded-statusuebergang): nur aus `offen` und nur ohne Betrag; wer verliert, bekommt keine Zeile.
            const r = await c.query(
              `UPDATE faelle SET status = 'erstattung_angefordert', erstattung_cent = $2, erstattung_notiz = $3, angefordert_am = now(), geaendert = now()
                WHERE id = $1 AND status = ANY($4::text[]) AND erstattung_cent IS NULL`, [id, body.betragCent, body.notiz ?? null, ["offen"]]);
            if (!r.rowCount) throw new HttpFehler("konflikt", "Für diesen Fall wurde schon eine Erstattung angefordert", { grund: "schon_erstattet" });
            await ctx.events.senden(c, "reklamation.erstattung_angefordert", { referenz: b.zahlungReferenz, betragCent: body.betragCent, grund: `Reklamation ${id}`, schluessel: id });
            await ctx.audit.log(c, { aktion: "erstattung_angefordert", ziel: id, details: { betragCent: body.betragCent } });
          });
          return new Antwort(202, { status: "erstattung_angefordert" });
        },
      },
      {
        methode: "POST", pfad: "/api/reklamation/:id/abschliessen", recht: BEARBEITEN, body: AbschliessenBody,
        handler: async ({ params, body, nutzer }) => {
          const id = idPruefen(params.id, "Fall nicht gefunden");
          await db(ctx).tx(nutzer!.id, async (c) => {
            const r = await c.query(
              `UPDATE faelle SET status = 'abgeschlossen', ergebnis = $2, abgeschlossen_am = now(), geaendert = now() WHERE id = $1 AND status = ANY($3::text[])`,
              [id, body.ergebnis, ["offen", "erstattung_angefordert", "erstattet"]]);
            if (!r.rowCount) {
              const da = await c.query("SELECT 1 FROM faelle WHERE id = $1", [id]);
              throw da.rowCount ? new HttpFehler("konflikt", "Der Fall ist schon abgeschlossen", { grund: "abgeschlossen" }) : new HttpFehler("nicht_gefunden", "Fall nicht gefunden");
            }
            await ctx.audit.log(c, { aktion: "abgeschlossen", ziel: id });
          });
          return { status: "abgeschlossen" };
        },
      },
    ];
  },
});
