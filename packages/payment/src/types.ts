// Zahlung ohne Stripe-Formate. Das Skelett kennt nur dieses Interface.
export interface CheckoutLine { name: string; unitAmountCents: number; quantity: number }
export interface CreateCheckoutInput {
  orderId: string;
  lines: CheckoutLine[];
  shippingCents: number;
  currency: string;
  shippingCountries: string[];
  locale: string;
  successUrl: string;
  cancelUrl: string;
}
export interface CheckoutSession { sessionId: string; url: string }
export interface Billing { email: string; name: string | null; address: string | null }
export type PaymentEvent =
  | { type: "paid"; orderId: string; sessionId: string; amountCents: number; currency: string; billing: Billing }
  | { type: "expired"; orderId: string; sessionId: string };

export interface PaymentGateway {
  readonly kind: "stripe" | "fake";
  createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession>;
  // Webhook-Body prüfen und übersetzen. null = Ereignis interessiert nicht.
  parseWebhook(rawBody: Buffer, signature: string): Promise<PaymentEvent | null>;
}
