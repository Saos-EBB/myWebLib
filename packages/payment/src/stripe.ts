import Stripe from "stripe";
import type { CheckoutSession, CreateCheckoutInput, PaymentEvent, PaymentGateway } from "./types";

// Stripe Checkout (gehostete Seite), Zahlung wird sofort eingezogen.
// Anders als früherer Shop (privat): keine Reservierung mit späterem capture. Für S2 reicht das.
export class StripeGateway implements PaymentGateway {
  readonly kind = "stripe" as const;
  private readonly stripe: Stripe.Stripe;

  constructor(secretKey: string, private readonly webhookSecret: string) {
    if (!secretKey) throw new Error("STRIPE_SECRET_KEY fehlt");
    if (!webhookSecret) throw new Error("STRIPE_WEBHOOK_SECRET fehlt");
    this.stripe = new Stripe(secretKey);
  }

  async createCheckout(i: CreateCheckoutInput): Promise<CheckoutSession> {
    const s = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: i.lines.map((l) => ({
        quantity: l.quantity,
        price_data: { currency: i.currency, unit_amount: l.unitAmountCents, product_data: { name: l.name } },
      })),
      shipping_address_collection: { allowed_countries: i.shippingCountries as any },
      shipping_options: [{ shipping_rate_data: { type: "fixed_amount", display_name: "Versand", fixed_amount: { amount: i.shippingCents, currency: i.currency } } }],
      billing_address_collection: "required",
      locale: i.locale as any,
      // Button-Lösung (§ 312j Abs. 3 BGB)
      custom_text: { submit: { message: "Mit Klick auf „Bezahlen“ bestellst du zahlungspflichtig." } },
      client_reference_id: i.orderId,
      metadata: { orderId: i.orderId },
      success_url: i.successUrl,
      cancel_url: i.cancelUrl,
    });
    if (!s.url) throw new Error("Stripe hat keine Checkout-URL geliefert");
    return { sessionId: s.id, url: s.url };
  }

  async parseWebhook(rawBody: Buffer, signature: string): Promise<PaymentEvent | null> {
    const e = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    if (e.type !== "checkout.session.completed" && e.type !== "checkout.session.async_payment_succeeded" && e.type !== "checkout.session.expired") return null;
    const s = e.data.object as Awaited<ReturnType<Stripe.Stripe["checkout"]["sessions"]["retrieve"]>>;
    const orderId = s.metadata?.orderId;
    if (!orderId) return null;
    if (e.type === "checkout.session.expired") return { type: "expired", orderId, sessionId: s.id };
    if (s.payment_status !== "paid") return null; // z. B. Überweisung noch offen, kommt als async_payment_succeeded
    const d = s.customer_details;
    const a = s.collected_information?.shipping_details?.address ?? d?.address;
    const address = a ? [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(" "), a.country].filter((x) => x && String(x).trim()).join("\n") : null;
    return {
      type: "paid", orderId, sessionId: s.id, amountCents: s.amount_total ?? 0, currency: s.currency ?? "",
      billing: { email: d?.email ?? "", name: s.collected_information?.shipping_details?.name ?? d?.name ?? null, address },
    };
  }
}
