import Stripe from "stripe";
import { HttpFehler } from "@mylib/kernel";
import type { IncomingMessage } from "node:http";

/**
 * Stripe Checkout (gehostete Seite, sofortiger Einzug). Vorbild: packages/payment/src/stripe.ts,
 * Reusable `stripe-checkout-bezahlt-und-abo`, `stripe-webhook-neutrale-events`, `idempotency-keys-fuer-zahlungsaufrufe`.
 * Übersetzt Stripe-Ereignisse in neutrale Ergebnisse; Stripe-Formate verlassen diese Datei nicht.
 */

export interface StripeVerbindung {
  readonly geheimnis: string;
  readonly webhookGeheimnis: string;
  /** Nur für Tests: lokaler Ersatz-Server statt api.stripe.com. */
  readonly api?: { readonly host: string; readonly port: number; readonly protocol: "http" | "https" };
}

export interface CheckoutStart {
  readonly zahlungId: string;
  readonly referenz: string;
  readonly betragCent: number;
  readonly waehrung: string;
  readonly erfolgUrl: string;
  readonly abbruchUrl: string;
}

/** Neutral: was der Webhook über eine Zahlung sagt. */
export type StripeErgebnis =
  | { readonly art: "bezahlt"; readonly ereignisId: string; readonly zahlungId: string; readonly sitzung: string; readonly betragCent: number; readonly waehrung: string; readonly zahlungsRef: string | null }
  | { readonly art: "fehlgeschlagen"; readonly ereignisId: string; readonly zahlungId: string; readonly sitzung: string }
  | { readonly art: "abo"; readonly ereignisId: string; readonly abo: AboStand }
  | { readonly art: "egal"; readonly ereignisId: string };

export type AboStatus = "offen" | "aktiv" | "ueberfaellig" | "beendet";
/** Was ein Stripe-Ereignis über ein Abo sagt. `zeit` = Ereigniszeit (Unix), ältere ändern nichts. Fehlende Felder bleiben, wie sie sind. */
export interface AboStand {
  readonly aboId: string;
  readonly zeit: number;
  readonly sitzung?: string;
  readonly anbieterId?: string;
  readonly kundenId?: string;
  readonly status?: AboStatus;
  readonly kuendigt?: boolean;
  readonly aktivBis?: number | null;
}

const id = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id);

/** Stripe-Status → eigener. `incomplete` = erste Zahlung offen. */
function aboStatus(s: Stripe.Subscription.Status): AboStatus {
  if (s === "active" || s === "trialing") return "aktiv";
  if (s === "past_due" || s === "unpaid" || s === "paused") return "ueberfaellig";
  if (s === "incomplete") return "offen";
  return "beendet";
}

export class StripeAnbieter {
  private readonly stripe: Stripe.Stripe;

  constructor(private readonly v: StripeVerbindung) {
    this.stripe = new Stripe(v.geheimnis, { maxNetworkRetries: 2, timeout: 10_000, ...(v.api ?? {}) });
  }

  /** Gleicher Idempotency-Key je Zahlung: ein Wiederholen nach Timeout legt keine zweite Sitzung an. */
  async checkout(s: CheckoutStart): Promise<{ sitzung: string; url: string }> {
    const r = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ quantity: 1, price_data: { currency: s.waehrung.toLowerCase(), unit_amount: s.betragCent, product_data: { name: s.referenz } } }],
      client_reference_id: s.zahlungId,
      metadata: { zahlung_id: s.zahlungId },
      success_url: s.erfolgUrl,
      cancel_url: s.abbruchUrl,
    }, { idempotencyKey: `zahlung-checkout-${s.zahlungId}` });
    if (!r.url) throw new Error("Stripe hat keine Checkout-URL geliefert");
    return { sitzung: r.id, url: r.url };
  }

  /** Checkout für ein Abo. `abo_id` steht in den Metadaten der Sitzung und des Abos, damit jedes spätere Ereignis zuzuordnen ist. */
  async aboCheckout(a: { aboId: string; preis: string; erfolgUrl: string; abbruchUrl: string }): Promise<{ sitzung: string; url: string }> {
    const r = await this.stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: a.preis, quantity: 1 }],
      client_reference_id: a.aboId,
      metadata: { abo_id: a.aboId },
      subscription_data: { metadata: { abo_id: a.aboId } },
      success_url: a.erfolgUrl,
      cancel_url: a.abbruchUrl,
    }, { idempotencyKey: `zahlung-abo-checkout-${a.aboId}` });
    if (!r.url) throw new Error("Stripe hat keine Checkout-URL geliefert");
    return { sitzung: r.id, url: r.url };
  }

  /** Kündigt zum Periodenende (bis dahin bezahlt). */
  async aboKuendigen(subId: string): Promise<void> {
    await this.stripe.subscriptions.update(subId, { cancel_at_period_end: true });
  }

  /** Beendet sofort (Kontolöschung). Schon beendet = ok, damit `loeschen` wiederholbar bleibt. */
  async aboBeenden(subId: string): Promise<void> {
    try {
      await this.stripe.subscriptions.cancel(subId);
    } catch (f) {
      const s = await this.stripe.subscriptions.retrieve(subId).catch(() => null);
      if (s?.status !== "canceled" && s?.status !== "incomplete_expired") throw f;
    }
  }

  /**
   * Erstattet auf die Zahlung beim Anbieter. Gleicher Idempotency-Key je Erstattung: Wiederholen erstattet nicht doppelt.
   * `pending` zählt als erledigt (Stripe zahlt in jedem Fall aus oder meldet `failed`; das Nachfassen per Webhook fehlt noch).
   */
  async erstatte(e: { erstattungId: string; zahlungsRef: string; betragCent: number }): Promise<{ id: string; ok: boolean }> {
    const r = await this.stripe.refunds.create(
      { payment_intent: e.zahlungsRef, amount: e.betragCent, metadata: { erstattung_id: e.erstattungId } },
      { idempotencyKey: `zahlung-erstattung-${e.erstattungId}` },
    );
    return { id: r.id, ok: r.status !== "failed" && r.status !== "canceled" };
  }

  /** Erstattungen seit `seitSek` (Unix), auch die im Stripe-Dashboard angelegten. Höchstens 1000. */
  async erstattungenSeit(seitSek: number): Promise<{ id: string; zahlungsRef: string; betragCent: number; ok: boolean }[]> {
    const aus: { id: string; zahlungsRef: string; betragCent: number; ok: boolean }[] = [];
    for await (const r of this.stripe.refunds.list({ created: { gte: seitSek }, limit: 100 })) {
      const pi = typeof r.payment_intent === "string" ? r.payment_intent : r.payment_intent?.id;
      if (pi) aus.push({ id: r.id, zahlungsRef: pi, betragCent: r.amount, ok: r.status === "succeeded" || r.status === "pending" });
      if (aus.length >= 1000) break;
    }
    return aus;
  }

  /** Für `route.webhook`: prüft Signatur und Alter (300 s) über die rohen Bytes, sonst 400 `signatur`. */
  pruefe(roh: Buffer, req: IncomingMessage): void {
    this.lies(roh, req);
  }

  lies(roh: Buffer, req: IncomingMessage): StripeErgebnis {
    const kopf = req.headers["stripe-signature"];
    if (typeof kopf !== "string") throw new HttpFehler("signatur", "Stripe-Signatur fehlt");
    let e: Stripe.Event;
    try {
      e = this.stripe.webhooks.constructEvent(roh, kopf, this.v.webhookGeheimnis);
    } catch {
      throw new HttpFehler("signatur", "Stripe-Signatur ungültig");
    }
    const egal = { art: "egal", ereignisId: e.id } as const;
    if (e.type === "customer.subscription.created" || e.type === "customer.subscription.updated" || e.type === "customer.subscription.deleted") {
      const sub = e.data.object as Stripe.Subscription;
      const aboId = sub.metadata?.abo_id;
      if (!aboId) return egal;
      const bis = sub.items?.data?.[0]?.current_period_end;
      return { art: "abo", ereignisId: e.id, abo: {
        aboId, zeit: e.created, anbieterId: sub.id, kundenId: id(sub.customer as string | { id: string }),
        status: e.type === "customer.subscription.deleted" ? "beendet" : aboStatus(sub.status), kuendigt: sub.cancel_at_period_end, aktivBis: bis ?? null,
      } };
    }
    if (!e.type.startsWith("checkout.session.")) return egal;
    const s = e.data.object as Stripe.Checkout.Session;
    if (s.mode === "subscription") {
      const aboId = s.metadata?.abo_id;
      if (!aboId || e.type !== "checkout.session.completed") return egal;
      // Nur Zuordnung; den Status liefern die customer.subscription.*-Ereignisse.
      return { art: "abo", ereignisId: e.id, abo: { aboId, zeit: e.created, sitzung: s.id, anbieterId: id(s.subscription as string | { id: string } | null), kundenId: id(s.customer as string | { id: string } | null) } };
    }
    const zahlungId = s.metadata?.zahlung_id;
    if (!zahlungId) return egal;
    switch (e.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        // completed mit payment_status unpaid = z. B. Überweisung noch offen, kommt später als async_payment_succeeded
        if (s.payment_status !== "paid") return egal;
        const pi = s.payment_intent;
        return { art: "bezahlt", ereignisId: e.id, zahlungId, sitzung: s.id, betragCent: s.amount_total ?? 0, waehrung: (s.currency ?? "").toUpperCase(), zahlungsRef: typeof pi === "string" ? pi : pi?.id ?? null };
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired":
        return { art: "fehlgeschlagen", ereignisId: e.id, zahlungId, sitzung: s.id };
      default:
        return egal;
    }
  }
}
