import { randomUUID } from "node:crypto";
import type { Billing, CheckoutSession, CreateCheckoutInput, PaymentEvent, PaymentGateway } from "./types";

// Nur lokal (PAYMENTS=fake): ersetzt Stripe, damit der ganze Weg ohne Stripe-Konto testbar ist.
// Sitzungen nur im Speicher und mit Ablauf (TTL); nach Neustart ist eine offene Testkasse weg.
// Idee aus früherer Shop (privat) (modules/core/payment/fake-payment.gateway.ts).
export class FakeGateway implements PaymentGateway {
  readonly kind = "fake" as const;
  private readonly sessions = new Map<string, { input: CreateCheckoutInput; amountCents: number; expiresAt: number }>();

  // payUrl(sessionId) = Seite, die die Testkasse zeigt (vom Skelett bereitgestellt)
  constructor(
    private readonly payUrl: (sessionId: string) => string,
    private readonly ttlMs = 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  // Abgelaufene Sitzungen entfernen (bei jedem Zugriff, kein Timer nötig)
  private purge() {
    const t = this.now();
    for (const [id, s] of this.sessions) if (s.expiresAt <= t) this.sessions.delete(id);
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
    this.purge();
    const sessionId = `fake_cs_${randomUUID()}`;
    const amountCents = input.lines.reduce((s, l) => s + l.unitAmountCents * l.quantity, 0) + input.shippingCents;
    this.sessions.set(sessionId, { input, amountCents, expiresAt: this.now() + this.ttlMs });
    return { sessionId, url: this.payUrl(sessionId) };
  }

  session(sessionId: string) {
    this.purge();
    const s = this.sessions.get(sessionId);
    return s ? { amountCents: s.amountCents, lines: s.input.lines, shippingCents: s.input.shippingCents, cancelUrl: s.input.cancelUrl } : null;
  }

  // Wie eine erfolgreiche Kartenzahlung bei Stripe
  pay(sessionId: string, billing: Billing): { event: PaymentEvent; successUrl: string } | null {
    this.purge();
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    this.sessions.delete(sessionId);
    return {
      event: { type: "paid", orderId: s.input.orderId, sessionId, amountCents: s.amountCents, currency: s.input.currency, billing },
      successUrl: s.input.successUrl,
    };
  }

  async parseWebhook(): Promise<PaymentEvent | null> { return null; }
}
