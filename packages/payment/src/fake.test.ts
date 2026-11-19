import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway } from "./fake";

test("Fake: Kasse anlegen, bezahlen, nur einmal", async () => {
  const g = new FakeGateway((id) => `/pay/${id}`);
  const s = await g.createCheckout({ orderId: "o1", lines: [{ name: "A", unitAmountCents: 4900, quantity: 2 }], shippingCents: 490, currency: "eur", shippingCountries: ["DE"], locale: "de", successUrl: "/ok", cancelUrl: "/no" });
  assert.equal(s.url, `/pay/${s.sessionId}`);
  assert.equal(g.session(s.sessionId)?.amountCents, 10290);
  const r = g.pay(s.sessionId, { email: "a@b.de", name: null, address: null });
  assert.deepEqual(r?.event, { type: "paid", orderId: "o1", sessionId: s.sessionId, amountCents: 10290, billing: { email: "a@b.de", name: null, address: null } });
  assert.equal(g.pay(s.sessionId, { email: "a@b.de", name: null, address: null }), null);
});
