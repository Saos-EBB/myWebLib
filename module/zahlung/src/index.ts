import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, KernelStartFehler, type ModulKontext, type ModulManifest, type Route } from "@mylib/kernel";
import { StripeAnbieter, type StripeErgebnis, type StripeVerbindung } from "./stripe";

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
}).strict().superRefine((c, ctx) => {
  if (c.anbieter !== "stripe") return;
  for (const k of ["erfolgUrl", "abbruchUrl"] as const) if (!c[k]) ctx.addIssue({ code: "custom", path: [k], message: "Pflicht bei anbieter stripe" });
});
export type ZahlungConfig = z.output<typeof ZahlungConfig>;
type Ctx = ModulKontext<ZahlungConfig>;

const Eingegangen = z.object({ zahlungId: z.uuid(), referenz: z.string(), betragCent: z.number().int().positive(), waehrung: z.string() }).strict();
const Fehlgeschlagen = z.object({ zahlungId: z.uuid(), referenz: z.string() }).strict();
const Erstattet = z.object({
  zahlungId: z.uuid(), referenz: z.string(), erstattungId: z.uuid(), betragCent: z.number().int().positive(), waehrung: z.string(),
  schluessel: z.string(), quelle: z.enum(["admin", "reklamation", "extern"]),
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
      const da = await c.query("SELECT id, status, betrag_cent FROM erstattungen WHERE schluessel = $1", [e.schluessel]);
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
           ON CONFLICT (schluessel) DO NOTHING RETURNING id`,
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
    version: "0.3.0",
    zweck: "Stripe (Einmalzahlung, Abos), Webhooks, Erstattungen, Fake-Zahlung für Dev.",
    braucht: [],
    config: ZahlungConfig,
    rechte: ["zahlung.erstatten"],
    routen: (ctx) => [...(ctx.config.anbieter === "fake" ? fakeRouten(ctx) : stripeRouten(ctx)), erstattenRoute(ctx)],
    migrationen: join(__dirname, "..", "sql"),
    ui: {},
    events: {
      sendet: { "zahlung.eingegangen": Eingegangen, "zahlung.fehlgeschlagen": Fehlgeschlagen, "zahlung.erstattet": Erstattet },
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
    // Gespeichert werden Referenz, Betrag und die Stripe-Sitzung, keine Person (kein Stripe-Kunde, keine E-Mail):
    // die Person kennt der Aufrufer. Mit Abos (user_id) kommen daten, export und loeschen (Schritt 3).
    daten: "keine",
    smoke: async (ctx) => {
      if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM zahlungen LIMIT 1"));
    },
  });
  return { manifest, starteZahlung, erstatte, abgleichen };
}

const standard = zahlungModul();
export const starteZahlung = standard.starteZahlung;
export const erstatte = standard.erstatte;
export default standard.manifest;
