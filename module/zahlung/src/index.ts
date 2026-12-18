import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, KernelStartFehler, type ModulKontext, type ModulManifest, type Route } from "@mylib/kernel";
import { StripeAnbieter, type AboStand, type StripeErgebnis, type StripeVerbindung } from "./stripe";

/**
 * Modul `zahlung` (Handoff docs/kernel/module/zahlung.md). Schritt 1: Manifest, Starten, Anbieter `fake`.
 * Schritt 2: Anbieter `stripe` (Checkout) und Webhook, Duplikat- und Reihenfolge-tolerant.
 * Ports sind nicht entschieden: `starteZahlung` ist nur eine Funktion des Moduls, die ein späterer Port `zahlung.starten` aufruft.
 */

export const ZahlungConfig = z.object({
  anbieter: z.enum(["fake", "stripe"]),
  waehrung: z.string().regex(/^[A-Z]{3}$/, "ISO 4217, z. B. EUR").default("EUR"),
  /** Nur Stripe: wohin Stripe nach dem Bezahlen bzw. Abbrechen weiterleitet. */
  erfolgUrl: z.url({ protocol: /^https?$/ }).optional(),
  abbruchUrl: z.url({ protocol: /^https?$/ }).optional(),
  /** Abo-Pläne: Name → Stripe-Preis (`price_…`, monatlich/jährlich legt der Preis in Stripe fest). Bei `fake` ohne Preis. */
  abos: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,40}$/, "Planname a-z 0-9 -"), z.object({ stripePreis: z.string().regex(/^price_/).optional() }).strict()).default({}),
}).strict().superRefine((c, ctx) => {
  if (c.anbieter !== "stripe") return;
  for (const k of ["erfolgUrl", "abbruchUrl"] as const) if (!c[k]) ctx.addIssue({ code: "custom", path: [k], message: "Pflicht bei anbieter stripe" });
  for (const [plan, p] of Object.entries(c.abos)) if (!p.stripePreis) ctx.addIssue({ code: "custom", path: ["abos", plan, "stripePreis"], message: "Pflicht bei anbieter stripe" });
});
export type ZahlungConfig = z.output<typeof ZahlungConfig>;
type Ctx = ModulKontext<ZahlungConfig>;

const Eingegangen = z.object({ zahlungId: z.uuid(), referenz: z.string(), betragCent: z.number().int().positive(), waehrung: z.string() }).strict();
const Fehlgeschlagen = z.object({ zahlungId: z.uuid(), referenz: z.string() }).strict();
const Erstattet = z.object({
  zahlungId: z.uuid(), referenz: z.string(), erstattungId: z.uuid(), betragCent: z.number().int().positive(), waehrung: z.string(),
  schluessel: z.string(), quelle: z.enum(["admin", "reklamation", "extern"]),
}).strict();
const AboGeaendert = z.object({
  aboId: z.uuid(), userId: z.uuid().nullable(), plan: z.string(), status: z.enum(["offen", "aktiv", "ueberfaellig", "beendet"]), kuendigt: z.boolean(), aktivBis: z.iso.datetime({ offset: true }).nullable(),
}).strict();
/** Vertrag für `reklamation` (noch nicht gebaut): `schluessel` macht die Anfrage idempotent (z. B. Fall-ID). */
export const ErstattungAngefordert = z.object({
  referenz: z.string().min(1).max(200), betragCent: z.number().int().positive(), grund: z.string().min(1).max(500), schluessel: z.string().min(1).max(150),
});

export interface Erstattung {
  /** Fehlt: der ganze noch nicht erstattete Rest. */
  readonly betragCent?: number;
  readonly grund: string;
  /** Gleicher Schlüssel = dieselbe Erstattung. */
  readonly schluessel: string;
  readonly quelle: "admin" | "reklamation";
}
export type ErstattungsErgebnis = { readonly id: string; readonly status: "offen" | "erledigt" | "fehlgeschlagen"; readonly betragCent: number };

export interface Start {
  readonly betragCent: number;
  readonly referenz: string;
}
export interface Gestartet {
  readonly id: string;
  /** Wohin der Käufer geht: Stripe Checkout oder beim Anbieter fake die Testkasse dieses Moduls. */
  readonly url: string;
}

const StartSchema = z.object({ betragCent: z.number().int().positive().max(100_000_000), referenz: z.string().min(1).max(200) }).strict();

const PortStartEin = z.object({
  betragCent: z.number().int().positive().max(100_000_000),
  waehrung: z.string().regex(/^[A-Z]{3}$/),
  referenz: z.string().min(1).max(200),
}).strict();

/** Der Aufrufer rechnet in einer anderen Währung als die Config der Zahlung. Meldung ohne Beträge. */
export class WaehrungFalsch extends Error {
  override name = "ZahlungWaehrungFalsch";
  readonly code = "zahlung.waehrung";
  constructor() { super("zahlung.waehrung"); }
}

/** Nur hier darf die Testkasse laufen. */
const FAKE_ERLAUBT: ReadonlySet<string> = new Set(["development", "test"]);
const Id = z.object({ id: z.uuid() });

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("zahlung braucht eine Datenbank");
  return ctx.db;
}

export interface ZahlungOptionen {
  /** Standard process.env. Liest NODE_ENV, bei anbieter stripe auch STRIPE_SECRET_KEY und STRIPE_WEBHOOK_SECRET. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Nur für Tests: Stripe-Ersatz-Server. */
  readonly stripeApi?: StripeVerbindung["api"];
}

/** Baut das Modul. `starteZahlung` braucht den Kontext, den der Kernel beim Laden dieses Manifests übergibt. */
export function zahlungModul(opt: ZahlungOptionen = {}) {
  const anbieter = new WeakMap<object, StripeAnbieter>();

  async function starteZahlung(ctx: Ctx, start: Start): Promise<Gestartet> {
    const s = StartSchema.parse(start);
    const zeile = await db(ctx).tx(null, async (c) => {
      const neu = await c.query(
        `INSERT INTO zahlungen (referenz, betrag_cent, waehrung, anbieter) VALUES ($1, $2, $3, $4)
         ON CONFLICT (referenz) WHERE status IN ('offen', 'bezahlt') DO NOTHING RETURNING id, status, betrag_cent, url`,
        [s.referenz, s.betragCent, ctx.config.waehrung, ctx.config.anbieter],
      );
      if (neu.rowCount) return neu.rows[0];
      return (await c.query("SELECT id, status, betrag_cent, url FROM zahlungen WHERE referenz = $1 AND status IN ('offen', 'bezahlt')", [s.referenz])).rows[0];
    });
    if (zeile.status === "bezahlt") throw new Error(`Referenz ${s.referenz} ist schon bezahlt`);
    if (zeile.betrag_cent !== s.betragCent) throw new Error(`Referenz ${s.referenz} ist schon mit anderem Betrag offen`);
    if (zeile.url) return { id: zeile.id, url: zeile.url };
    if (ctx.config.anbieter === "fake") return { id: zeile.id, url: `/zahlung/fake/${zeile.id}` };
    // Stripe außerhalb der tx. Scheitert der Aufruf, bleibt die Zahlung offen ohne URL; der nächste Versuch nimmt denselben Idempotency-Key.
    const st = anbieter.get(ctx);
    if (!st) throw new Error("zahlung: Stripe nicht verbunden");
    const r = await st.checkout({ zahlungId: zeile.id, referenz: s.referenz, betragCent: s.betragCent, waehrung: ctx.config.waehrung, erfolgUrl: ctx.config.erfolgUrl!, abbruchUrl: ctx.config.abbruchUrl! });
    await db(ctx).tx(null, (c) => c.query("UPDATE zahlungen SET anbieter_id = $2, url = $3, geaendert = now() WHERE id = $1", [zeile.id, r.sitzung, r.url]));
    return { id: zeile.id, url: r.url };
  }

  /**
   * Setzt eine offene Zahlung auf bezahlt oder fehlgeschlagen und sendet das Event in derselben tx.
   * Nur `offen` ändert sich: ein spätes „abgelaufen“ nach „bezahlt“ (Reihenfolge) oder ein Doppel ändert nichts.
   * Mit `pruefen` nur, wenn Betrag und Währung vom Anbieter passen.
   */
  async function abschliessen(ctx: Ctx, c: PoolClient, id: string, ergebnis: "bezahlt" | "fehlgeschlagen", pruefen?: { betragCent: number; waehrung: string; zahlungsRef?: string | null }) {
    const r = await c.query(
      `UPDATE zahlungen SET status = $2, zahlungs_ref = COALESCE($6, zahlungs_ref), geaendert = now() WHERE id = $1 AND anbieter = $3 AND status = 'offen'
       AND ($4::integer IS NULL OR (betrag_cent = $4 AND waehrung = $5))
       RETURNING id, referenz, betrag_cent, waehrung`,
      [id, ergebnis, ctx.config.anbieter, pruefen?.betragCent ?? null, pruefen?.waehrung ?? null, pruefen?.zahlungsRef ?? null],
    );
    if (r.rowCount) {
      const z0 = r.rows[0];
      if (ergebnis === "bezahlt") await ctx.events.senden(c, "zahlung.eingegangen", { zahlungId: z0.id, referenz: z0.referenz, betragCent: z0.betrag_cent, waehrung: z0.waehrung });
      else await ctx.events.senden(c, "zahlung.fehlgeschlagen", { zahlungId: z0.id, referenz: z0.referenz });
      return { status: ergebnis };
    }
    const alt = await c.query("SELECT status, betrag_cent, waehrung FROM zahlungen WHERE id = $1 AND anbieter = $2", [id, ctx.config.anbieter]);
    if (!alt.rowCount) return null;
    if (pruefen && alt.rows[0].status === "offen") {
      ctx.log("error", "zahlung: Betrag vom Anbieter passt nicht, nicht gebucht", { zahlungId: id, erwartet: alt.rows[0].betrag_cent, waehrung: alt.rows[0].waehrung, bekommen: pruefen });
    }
    return { status: alt.rows[0].status as string };
  }

  /** Bucht die Erstattung als erledigt (nur aus `offen`), sendet `zahlung.erstattet` und schreibt das Audit, in einer tx. */
  async function erstattungErledigt(ctx: Ctx, c: PoolClient, id: string, anbieterId: string) {
    const r = await c.query(
      `UPDATE erstattungen e SET status = 'erledigt', anbieter_id = $2, geaendert = now() FROM zahlungen z
       WHERE e.id = $1 AND e.status = 'offen' AND z.id = e.zahlung_id
       RETURNING e.id, e.zahlung_id, e.betrag_cent, e.schluessel, e.quelle, e.grund, z.referenz, z.waehrung`,
      [id, anbieterId],
    );
    if (!r.rowCount) return;
    const e = r.rows[0];
    await ctx.events.senden(c, "zahlung.erstattet", {
      zahlungId: e.zahlung_id, referenz: e.referenz, erstattungId: e.id, betragCent: e.betrag_cent, waehrung: e.waehrung, schluessel: e.schluessel, quelle: e.quelle,
    });
    await ctx.audit.log(c, { aktion: "erstattet", ziel: e.zahlung_id, grund: e.grund, details: { erstattungId: e.id, betragCent: e.betrag_cent, quelle: e.quelle } });
  }

  /** Ruft den Anbieter für eine offene Erstattung. Scheitert der Aufruf, bleibt sie offen (der Job `abgleichen` versucht es wieder). */
  async function erstattungAusfuehren(ctx: Ctx, userId: string | null, id: string): Promise<void> {
    const e = (await db(ctx).tx(null, (c) => c.query(
      "SELECT e.id, e.betrag_cent, e.status, z.zahlungs_ref FROM erstattungen e JOIN zahlungen z ON z.id = e.zahlung_id WHERE e.id = $1", [id],
    ))).rows[0];
    if (!e || e.status !== "offen") return;
    let anbieterId: string, ok = true;
    if (ctx.config.anbieter === "fake") anbieterId = `fake_re_${e.id}`;
    else {
      if (!e.zahlungs_ref) throw new Error(`zahlung: Erstattung ${id} ohne Zahlung beim Anbieter`);
      const r = await anbieter.get(ctx)!.erstatte({ erstattungId: e.id, zahlungsRef: e.zahlungs_ref, betragCent: e.betrag_cent });
      anbieterId = r.id; ok = r.ok;
    }
    await db(ctx).tx(userId, async (c) => {
      if (ok) return erstattungErledigt(ctx, c, id, anbieterId);
      const f = await c.query("UPDATE erstattungen SET status = 'fehlgeschlagen', anbieter_id = $2, geaendert = now() WHERE id = $1 AND status = 'offen' RETURNING zahlung_id", [id, anbieterId]);
      if (f.rowCount) await ctx.audit.log(c, { aktion: "erstattung_fehlgeschlagen", ziel: f.rows[0].zahlung_id, details: { erstattungId: id } });
    });
  }

  /**
   * Legt eine Erstattung an (oder liefert die mit gleichem Schlüssel) und führt sie aus. Nur auf bezahlte Zahlungen,
   * höchstens bis zum noch nicht erstatteten Rest. Die Zeile sperrt die Zahlung (FOR UPDATE): zwei gleichzeitige
   * Erstattungen können zusammen nicht mehr als den Betrag erstatten.
   */
  async function erstatte(ctx: Ctx, userId: string | null, zahlungId: string, e: Erstattung): Promise<ErstattungsErgebnis> {
    const angelegt = await db(ctx).tx(userId, async (c) => {
      // Erst sperren, dann den Schlüssel prüfen: so sieht eine gleichzeitige zweite Anfrage die erste Zeile.
      const z0 = await c.query("SELECT status, betrag_cent FROM zahlungen WHERE id = $1 FOR UPDATE", [zahlungId]);
      if (!z0.rowCount) throw new HttpFehler("nicht_gefunden", "Zahlung nicht gefunden");
      const da = await c.query("SELECT id, status, betrag_cent FROM erstattungen WHERE zahlung_id = $1 AND schluessel = $2", [zahlungId, e.schluessel]);
      if (da.rowCount) return { ...da.rows[0], neu: false };
      if (z0.rows[0].status !== "bezahlt") throw new HttpFehler("ungueltig", "Nur bezahlte Zahlungen lassen sich erstatten");
      const schon = Number((await c.query("SELECT coalesce(sum(betrag_cent), 0) AS s FROM erstattungen WHERE zahlung_id = $1 AND status <> 'fehlgeschlagen'", [zahlungId])).rows[0].s);
      const rest = z0.rows[0].betrag_cent - schon;
      const betrag = e.betragCent ?? rest;
      if (betrag <= 0 || betrag > rest) throw new HttpFehler("ungueltig", `Höchstens ${rest} Cent erstattbar`);
      const neu = await c.query(
        "INSERT INTO erstattungen (zahlung_id, betrag_cent, grund, schluessel, quelle) VALUES ($1, $2, $3, $4, $5) RETURNING id, status, betrag_cent",
        [zahlungId, betrag, e.grund, e.schluessel, e.quelle],
      );
      await ctx.audit.log(c, { aktion: "erstattung_angelegt", ziel: zahlungId, grund: e.grund, details: { erstattungId: neu.rows[0].id, betragCent: betrag, quelle: e.quelle } });
      return { ...neu.rows[0], neu: true };
    });
    if (angelegt.status === "offen") {
      try {
        await erstattungAusfuehren(ctx, userId, angelegt.id);
      } catch (f) {
        ctx.log("error", "zahlung: Erstattung beim Anbieter gescheitert, bleibt offen", { erstattungId: angelegt.id, fehler: String(f) });
      }
    }
    const jetzt = (await db(ctx).tx(null, (c) => c.query("SELECT id, status, betrag_cent FROM erstattungen WHERE id = $1", [angelegt.id]))).rows[0];
    return { id: jetzt.id, status: jetzt.status, betragCent: jetzt.betrag_cent };
  }

  /**
   * Täglich: offene Erstattungen erneut versuchen; bei Stripe Erstattungen der letzten 3 Tage holen, die außerhalb
   * (Dashboard) angelegt wurden, und als `extern` buchen. Idempotent über den Schlüssel `extern-<re_…>`.
   */
  async function abgleichen(ctx: Ctx): Promise<void> {
    const offen = (await db(ctx).tx(null, (c) => c.query("SELECT id FROM erstattungen WHERE status = 'offen' ORDER BY erstellt LIMIT 500"))).rows;
    for (const o of offen) {
      try { await erstattungAusfuehren(ctx, null, o.id); } catch (f) { ctx.log("error", "zahlung: Erstattung weiter offen", { erstattungId: o.id, fehler: String(f) }); }
    }
    const st = anbieter.get(ctx);
    if (!st) return;
    for (const r of await st.erstattungenSeit(Math.floor(Date.now() / 1000) - 3 * 86_400)) {
      if (!r.ok) continue;
      await db(ctx).tx(null, async (c) => {
        const bekannt = await c.query("SELECT 1 FROM erstattungen WHERE anbieter_id = $1", [r.id]);
        if (bekannt.rowCount) return;
        const z0 = await c.query("SELECT id FROM zahlungen WHERE zahlungs_ref = $1 AND anbieter = 'stripe' FOR UPDATE", [r.zahlungsRef]);
        if (!z0.rowCount) return;
        const neu = await c.query(
          `INSERT INTO erstattungen (zahlung_id, betrag_cent, grund, schluessel, quelle) VALUES ($1, $2, 'außerhalb erstattet (Stripe)', $3, 'extern')
           ON CONFLICT (zahlung_id, schluessel) DO NOTHING RETURNING id`,
          [z0.rows[0].id, r.betragCent, `extern-${r.id}`],
        );
        if (neu.rowCount) await erstattungErledigt(ctx, c, neu.rows[0].id, r.id);
      });
    }
  }

  function erstattenRoute(ctx: Ctx): Route<any, any> {
    return {
      methode: "POST", pfad: "/api/zahlung/:id/erstatten", recht: "zahlung.erstatten",
      body: z.object({ betragCent: z.number().int().positive().optional(), grund: z.string().trim().min(3).max(500), schluessel: z.string().min(1).max(150).optional() }).strict(),
      handler: async (a) => {
        const p = Id.safeParse(a.params);
        if (!p.success) throw new HttpFehler("nicht_gefunden");
        const b = a.body as { betragCent?: number; grund: string; schluessel?: string };
        const r = await erstatte(ctx, a.nutzer!.id, p.data.id, { betragCent: b.betragCent, grund: b.grund, schluessel: `admin-${b.schluessel ?? randomUUID()}`, quelle: "admin" });
        return r.status === "offen" ? new Antwort(202, r) : r;
      },
    };
  }

  const ABO_SPALTEN = "id, user_id, plan, status, kuendigt, aktiv_bis, url, anbieter_id";
  const aboAusZeile = (r: any) => ({ id: r.id as string, plan: r.plan as string, status: r.status as string, kuendigt: r.kuendigt as boolean, aktivBis: r.aktiv_bis ? new Date(r.aktiv_bis).toISOString() : null });
  async function aboEvent(ctx: Ctx, c: PoolClient, r: any) {
    await ctx.events.senden(c, "zahlung.abo_geaendert", { aboId: r.id, userId: r.user_id, plan: r.plan, status: r.status, kuendigt: r.kuendigt, aktivBis: r.aktiv_bis ? new Date(r.aktiv_bis).toISOString() : null });
  }

  /**
   * Wendet ein Stripe-Ereignis auf ein Abo an, in der tx der Duplikatsperre. Reihenfolge-tolerant: ältere Ereignisse
   * (`stand`) ändern nichts, `beendet` bleibt beendet, ein fremdes Stripe-Abo mit derselben abo_id wird ignoriert.
   */
  async function aboAnwenden(ctx: Ctx, c: PoolClient, a: AboStand) {
    const p = Id.safeParse({ id: a.aboId });
    if (!p.success) return;
    const alt = (await c.query(`SELECT ${ABO_SPALTEN}, stand FROM abos WHERE id = $1 AND anbieter = 'stripe' FOR UPDATE`, [p.data.id])).rows[0];
    if (!alt || (a.anbieterId && alt.anbieter_id && alt.anbieter_id !== a.anbieterId)) { ctx.log("warn", "zahlung: Abo-Ereignis zu unbekanntem Abo", { aboId: a.aboId }); return; }
    // Zuordnung (anbieter_id, kunden_id, sitzung) immer; Status nur, wenn das Ereignis neuer ist und das Abo nicht beendet.
    const statusNeu = a.status !== undefined && alt.status !== "beendet" && (alt.stand === null || Number(alt.stand) <= a.zeit);
    const r = (await c.query(
      `UPDATE abos SET anbieter_id = coalesce(anbieter_id, $2), kunden_id = coalesce(kunden_id, $3), sitzung = coalesce(sitzung, $4),
         status = CASE WHEN $5 THEN $6 ELSE status END, kuendigt = CASE WHEN $5 THEN $7 ELSE kuendigt END,
         aktiv_bis = CASE WHEN $5 THEN to_timestamp($8) ELSE aktiv_bis END, stand = CASE WHEN $5 THEN $9 ELSE stand END,
         url = CASE WHEN $5 AND $6 <> 'offen' THEN NULL ELSE url END, geaendert = now()
       WHERE id = $1 RETURNING ${ABO_SPALTEN}`,
      [p.data.id, a.anbieterId ?? null, a.kundenId ?? null, a.sitzung ?? null, statusNeu, a.status ?? null, a.kuendigt ?? false, a.aktivBis ?? null, a.zeit],
    )).rows[0];
    if (statusNeu && (r.status !== alt.status || r.kuendigt !== alt.kuendigt || String(r.aktiv_bis) !== String(alt.aktiv_bis))) await aboEvent(ctx, c, r);
  }

  /** Startet ein Abo für `userId`. Angefangenes Abo desselben Plans: dasselbe (gleiche URL). Laufendes: Fehler. */
  async function starteAbo(ctx: Ctx, userId: string, plan: string): Promise<{ id: string; url: string }> {
    const p = ctx.config.abos[plan];
    if (!p) throw new HttpFehler("ungueltig", `Unbekannter Plan '${plan}'`);
    const zeile = await db(ctx).tx(userId, async (c) => {
      const neu = await c.query(
        `INSERT INTO abos (user_id, plan, anbieter) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, plan) WHERE status IN ('offen', 'aktiv', 'ueberfaellig') DO NOTHING RETURNING ${ABO_SPALTEN}`,
        [userId, plan, ctx.config.anbieter],
      );
      return neu.rows[0] ?? (await c.query(`SELECT ${ABO_SPALTEN} FROM abos WHERE user_id = $1 AND plan = $2 AND status IN ('offen', 'aktiv', 'ueberfaellig')`, [userId, plan])).rows[0];
    });
    if (zeile.status !== "offen") throw new HttpFehler("ungueltig", "Dieses Abo läuft schon");
    if (zeile.url) return { id: zeile.id, url: zeile.url };
    if (ctx.config.anbieter === "fake") return { id: zeile.id, url: `/zahlung/fake/abo/${zeile.id}` };
    const r = await anbieter.get(ctx)!.aboCheckout({ aboId: zeile.id, preis: p.stripePreis!, erfolgUrl: ctx.config.erfolgUrl!, abbruchUrl: ctx.config.abbruchUrl! });
    await db(ctx).tx(userId, (c) => c.query("UPDATE abos SET sitzung = $2, url = $3, geaendert = now() WHERE id = $1", [zeile.id, r.sitzung, r.url]));
    return { id: zeile.id, url: r.url };
  }

  /** Eigene Abos: angemeldet (Route `oeffentlich`, weil es kein Recht „angemeldet“ gibt; geprüft hier). */
  function aboRouten(ctx: Ctx): Route<any, any>[] {
    const nutzer = (a: { nutzer: { id: string } | null }) => { if (!a.nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig"); return a.nutzer.id; };
    return [
      { methode: "GET", pfad: "/api/zahlung/abos", oeffentlich: true, handler: async (a) => {
        const uid = nutzer(a);
        const r = await db(ctx).tx(uid, (c) => c.query(`SELECT ${ABO_SPALTEN} FROM abos WHERE user_id = $1 ORDER BY erstellt DESC LIMIT 100`, [uid]));
        return { abos: r.rows.map((x) => ({ ...aboAusZeile(x), url: x.status === "offen" ? x.url : null })), plaene: Object.keys(ctx.config.abos) };
      } },
      { methode: "POST", pfad: "/api/zahlung/abos", oeffentlich: true, rate: { max: 20, fensterSek: 3600 }, body: z.object({ plan: z.string().max(41) }).strict(),
        handler: (a) => starteAbo(ctx, nutzer(a), (a.body as { plan: string }).plan) },
      { methode: "POST", pfad: "/api/zahlung/abos/:id/kuendigen", oeffentlich: true, handler: async (a) => {
        const uid = nutzer(a);
        const p = Id.safeParse(a.params);
        if (!p.success) throw new HttpFehler("nicht_gefunden");
        const abo = (await db(ctx).tx(uid, (c) => c.query(`SELECT ${ABO_SPALTEN} FROM abos WHERE id = $1 AND user_id = $2`, [p.data.id, uid]))).rows[0];
        if (!abo) throw new HttpFehler("nicht_gefunden");
        if (abo.status !== "aktiv" && abo.status !== "ueberfaellig") throw new HttpFehler("ungueltig", "Nur laufende Abos lassen sich kündigen");
        if (abo.kuendigt) return aboAusZeile(abo);
        if (ctx.config.anbieter === "stripe") await anbieter.get(ctx)!.aboKuendigen(abo.anbieter_id);
        return db(ctx).tx(uid, async (c) => {
          const r = (await c.query(`UPDATE abos SET kuendigt = true, geaendert = now() WHERE id = $1 AND NOT kuendigt RETURNING ${ABO_SPALTEN}`, [abo.id])).rows[0];
          if (r) await aboEvent(ctx, c, r);
          return aboAusZeile(r ?? abo);
        });
      } },
    ];
  }

  /** Art. 15: Abos der Person (ohne Stripe-URLs). */
  async function aboExport(personId: string, ctx: Ctx) {
    const r = await db(ctx).tx(null, (c) => c.query("SELECT id, plan, anbieter, status, kuendigt, aktiv_bis, kunden_id, erstellt FROM abos WHERE user_id = $1 ORDER BY erstellt", [personId]));
    return { abos: r.rows };
  }

  /**
   * Art. 17: laufende Abos sofort beenden (sonst bucht Stripe weiter ab), dann user_id entfernen. Die Zeile bleibt
   * (aufbewahrung gesetzlich: Nachweis der Zahlungen), ohne Bezug zur Person. Wiederholbar.
   */
  async function aboLoeschen(personId: string, ctx: Ctx) {
    const laufend = (await db(ctx).tx(null, (c) => c.query("SELECT id, anbieter_id FROM abos WHERE user_id = $1 AND status IN ('offen', 'aktiv', 'ueberfaellig')", [personId]))).rows;
    for (const a of laufend) if (ctx.config.anbieter === "stripe" && a.anbieter_id) await anbieter.get(ctx)!.aboBeenden(a.anbieter_id);
    await db(ctx).tx(null, async (c) => {
      const r = await c.query(`UPDATE abos SET status = 'beendet', kuendigt = false, url = NULL, geaendert = now() WHERE user_id = $1 AND status <> 'beendet' RETURNING ${ABO_SPALTEN}`, [personId]);
      for (const x of r.rows) await aboEvent(ctx, c, { ...x, user_id: null });
      await c.query("UPDATE abos SET user_id = NULL, geaendert = now() WHERE user_id = $1", [personId]);
    });
  }

  function fakeRouten(ctx: Ctx): Route<any, any>[] {
    // Positivliste: ohne NODE_ENV (vergessen in Produktion) könnte sonst jeder über die Testkasse Zahlungen auf bezahlt setzen.
    const nodeEnv = (opt.env ?? process.env).NODE_ENV;
    if (!FAKE_ERLAUBT.has(nodeEnv ?? "")) {
      throw new KernelStartFehler([`Modul 'zahlung': Anbieter fake nur mit NODE_ENV=development oder test (ist: ${nodeEnv ?? "nicht gesetzt"})`]);
    }
    const fake = (ergebnis: "bezahlt" | "fehlgeschlagen") => async (a: { params: Readonly<Record<string, string>> }) => {
      const p = Id.safeParse(a.params);
      if (!p.success) throw new HttpFehler("nicht_gefunden");
      const r = await db(ctx).tx(null, (c) => abschliessen(ctx, c, p.data.id, ergebnis));
      if (!r) throw new HttpFehler("nicht_gefunden");
      return r;
    };
    return [
      { methode: "POST", pfad: "/api/zahlung/fake/:id/bezahlen", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: fake("bezahlt") },
      { methode: "POST", pfad: "/api/zahlung/fake/:id/ablehnen", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: fake("fehlgeschlagen") },
      // Testkasse für Abos: aktiv für 30 Tage.
      { methode: "POST", pfad: "/api/zahlung/fake/abo/:id/bezahlen", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: async (a) => {
        const p = Id.safeParse(a.params);
        if (!p.success) throw new HttpFehler("nicht_gefunden");
        return db(ctx).tx(null, async (c) => {
          const r = (await c.query(`UPDATE abos SET status = 'aktiv', aktiv_bis = now() + interval '30 days', url = NULL, geaendert = now() WHERE id = $1 AND anbieter = 'fake' AND status = 'offen' RETURNING ${ABO_SPALTEN}`, [p.data.id])).rows[0];
          if (r) { await aboEvent(ctx, c, r); return aboAusZeile(r); }
          const alt = (await c.query(`SELECT ${ABO_SPALTEN} FROM abos WHERE id = $1 AND anbieter = 'fake'`, [p.data.id])).rows[0];
          if (!alt) throw new HttpFehler("nicht_gefunden");
          return aboAusZeile(alt);
        });
      } },
    ];
  }

  function stripeRouten(ctx: Ctx): Route<any, any>[] {
    const env = opt.env ?? process.env;
    const geheimnis = env.STRIPE_SECRET_KEY, webhookGeheimnis = env.STRIPE_WEBHOOK_SECRET;
    const fehlt = [!geheimnis && "STRIPE_SECRET_KEY", !webhookGeheimnis && "STRIPE_WEBHOOK_SECRET"].filter(Boolean);
    if (fehlt.length) throw new KernelStartFehler([`Modul 'zahlung': ${fehlt.join(", ")} fehlt in der Umgebung (anbieter stripe)`]);
    const st = new StripeAnbieter({ geheimnis: geheimnis!, webhookGeheimnis: webhookGeheimnis!, api: opt.stripeApi });
    anbieter.set(ctx, st);
    // Der Prüfer liest das Ereignis aus den geprüften rohen Bytes; der Handler nimmt genau dieses Ergebnis.
    const gelesen = new WeakMap<IncomingMessage, StripeErgebnis>();
    return [{
      methode: "POST", pfad: "/api/zahlung/webhook", oeffentlich: true,
      body: z.unknown(),
      webhook: (roh, req) => { gelesen.set(req, st.lies(roh, req)); },
      handler: async (a) => {
        const e = gelesen.get(a.req);
        if (!e) throw new HttpFehler("signatur");
        await db(ctx).tx(null, async (c) => {
          // Duplikatsperre in derselben tx wie die Statusänderung: dasselbe Ereignis zweimal = einmal verarbeitet.
          const neu = await c.query("INSERT INTO webhook_ereignisse (anbieter, ereignis_id) VALUES ('stripe', $1) ON CONFLICT DO NOTHING", [e.ereignisId]);
          if (!neu.rowCount || e.art === "egal") return;
          if (e.art === "abo") return aboAnwenden(ctx, c, e.abo);
          const z0 = Id.safeParse({ id: e.zahlungId });
          const ok = z0.success && (await c.query("SELECT 1 FROM zahlungen WHERE id = $1 AND anbieter_id = $2", [z0.data.id, e.sitzung])).rowCount;
          if (!z0.success || !ok) { ctx.log("warn", "zahlung: Webhook zu unbekannter Sitzung", { zahlungId: e.zahlungId }); return; }
          await abschliessen(ctx, c, z0.data.id, e.art, e.art === "bezahlt" ? { betragCent: e.betragCent, waehrung: e.waehrung, zahlungsRef: e.zahlungsRef } : undefined);
        });
        return { ok: true };
      },
    }];
  }

  const manifest: ModulManifest<typeof ZahlungConfig> = defineModul({
    name: "zahlung",
    version: "0.4.0",
    zweck: "Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.",
    status: "live",
    bedarf: { ramMb: 17, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
    braucht: [],
    config: ZahlungConfig,
    rechte: ["zahlung.erstatten"],
    routen: (ctx) => [...(ctx.config.anbieter === "fake" ? fakeRouten(ctx) : stripeRouten(ctx)), erstattenRoute(ctx), ...aboRouten(ctx)],
    migrationen: join(__dirname, "..", "sql"),
    ui: { seiten: "./ui/seiten" },
    events: {
      sendet: { "zahlung.eingegangen": Eingegangen, "zahlung.fehlgeschlagen": Fehlgeschlagen, "zahlung.erstattet": Erstattet, "zahlung.abo_geaendert": AboGeaendert },
      hoert: {
        // Idempotent über den Schlüssel. Unbekannte oder unbezahlte Referenz: Fehler, damit der Job sichtbar in kernel.tot landet.
        "reklamation.erstattung_angefordert": async (daten, ctx) => {
          const d = ErstattungAngefordert.parse(daten);
          const z0 = (await db(ctx).tx(null, (c) => c.query("SELECT id FROM zahlungen WHERE referenz = $1 AND status = 'bezahlt'", [d.referenz]))).rows[0];
          if (!z0) throw new Error(`zahlung: keine bezahlte Zahlung zur Referenz ${d.referenz}`);
          await erstatte(ctx, null, z0.id, { betragCent: d.betragCent, grund: d.grund, schluessel: `reklamation-${d.schluessel}`, quelle: "reklamation" });
        },
      },
    },
    jobs: {
      // Externe Erstattungen abgleichen, offene erneut versuchen (Handoff: täglich).
      abgleichen: { handler: (_d, ctx) => abgleichen(ctx), cron: "40 4 * * *", policy: "singleton" },
    },
    // Einmalzahlungen speichern keine Person (die kennt der Aufrufer). Abos gehören einem Nutzer.
    ports: {
      // Für `bestellung` und `guthaben`: dieselbe Logik wie `starteZahlung`, dazu die Währung der Aufrufer-Seite (nie ein Betrag in falscher Währung).
      starten: {
        ein: PortStartEin,
        aus: z.object({ id: z.uuid(), url: z.string().min(1) }).strict(),
        fn: async (ein: z.output<typeof PortStartEin>, ctx: Ctx) => {
          if (ein.waehrung !== ctx.config.waehrung) throw new WaehrungFalsch();
          return starteZahlung(ctx, { betragCent: ein.betragCent, referenz: ein.referenz });
        },
      },
    },
    daten: [{ tabelle: "abos", personenbezug: ["user_id", "kunden_id"], zweck: "Abo-Verwaltung", aufbewahrung: "gesetzlich" }],
    export: aboExport,
    loeschen: aboLoeschen,
    smoke: async (ctx) => {
      if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM zahlungen LIMIT 1"));
    },
  });
  return { manifest, starteZahlung, erstatte, abgleichen, starteAbo };
}

const standard = zahlungModul();
export const starteZahlung = standard.starteZahlung;
export const erstatte = standard.erstatte;
export default standard.manifest;
