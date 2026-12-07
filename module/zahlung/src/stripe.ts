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
  | { readonly art: "bezahlt"; readonly ereignisId: string; readonly zahlungId: string; readonly sitzung: string; readonly betragCent: number; readonly waehrung: string }
  | { readonly art: "fehlgeschlagen"; readonly ereignisId: string; readonly zahlungId: string; readonly sitzung: string }
  | { readonly art: "egal"; readonly ereignisId: string };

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
    if (!e.type.startsWith("checkout.session.")) return egal;
    const s = e.data.object as Stripe.Checkout.Session;
    const zahlungId = s.metadata?.zahlung_id;
    if (!zahlungId) return egal;
    switch (e.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        // completed mit payment_status unpaid = z. B. Überweisung noch offen, kommt später als async_payment_succeeded
        if (s.payment_status !== "paid") return egal;
        return { art: "bezahlt", ereignisId: e.id, zahlungId, sitzung: s.id, betragCent: s.amount_total ?? 0, waehrung: (s.currency ?? "").toUpperCase() };
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired":
        return { art: "fehlgeschlagen", ereignisId: e.id, zahlungId, sitzung: s.id };
      default:
        return egal;
    }
  }
}
