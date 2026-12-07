import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import Stripe from "stripe";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { zahlungModul, type ZahlungConfig } from "./index";

// Keine echten Stripe-Keys: ein lokaler Ersatz-Server antwortet auf POST /v1/checkout/sessions,
// Webhooks werden mit der Testfunktion der Stripe-Bibliothek signiert.
const SK = "sk_test_nur_lokal";
const WHSEC = "whsec_nur_lokal_" + "x".repeat(24);
const TENANT = { anbieter: "stripe", erfolgUrl: "https://shop.example/danke", abbruchUrl: "https://shop.example/kasse" };

describe("zahlung mit Stripe ohne DB", () => {
  test("ohne Secrets oder URLs startet der Kernel nicht", async () => {
    await assert.rejects(
      ladeKernel({ manifeste: [zahlungModul({ env: {} }).manifest], tenant: { module: { zahlung: TENANT } }, log: () => {} }),
      /STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET fehlt/,
    );
    await assert.rejects(
      ladeKernel({ manifeste: [zahlungModul({ env: { STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WHSEC } }).manifest], tenant: { module: { zahlung: { anbieter: "stripe" } } }, log: () => {} }),
      /erfolgUrl: Pflicht bei anbieter stripe/,
    );
  });

  test("mit Stripe gibt es keine Testkasse, auch in Produktion", async () => {
    const k = await ladeKernel({ manifeste: [zahlungModul({ env: { NODE_ENV: "production", STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WHSEC } }).manifest], tenant: { module: { zahlung: TENANT } }, log: () => {} });
    const pfade = k.router.routen.filter((r) => r.pfad.startsWith("/api/zahlung")).map((r) => `${r.methode} ${r.pfad}`);
    assert.deepEqual(pfade, ["POST /api/zahlung/webhook", "POST /api/zahlung/:id/erstatten"]);
    await k.stoppen();
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_zahlung_stripe_test";

describe("zahlung mit Stripe gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let api: Server;
  let url = "";
  let ctx: ModulKontext<ZahlungConfig>;
  let modul: ReturnType<typeof zahlungModul>;
  let starte: ReturnType<typeof zahlungModul>["starteZahlung"];
  const refundsListe: unknown[] = [];
  let stripeKaputt = false;
  const anStripe: { body: string; schluessel: string | undefined }[] = [];
  const sitzungen = new Map<string, string>();
  const eingegangen: unknown[] = [];
  const fehlgeschlagen: unknown[] = [];
  const erstattet: any[] = [];
  const logs: string[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Zahlungs-Events.", braucht: ["zahlung"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "zahlung.eingegangen": async (d) => { eingegangen.push(d); },
      "zahlung.fehlgeschlagen": async (d) => { fehlgeschlagen.push(d); },
      "zahlung.erstattet": async (d) => { erstattet.push(d); },
    } },
  });

  before(async () => {
    // Ersatz für api.stripe.com: gleicher Idempotency-Key → gleiche Sitzung, wie bei Stripe.
    api = createServer((req, res) => {
      let b = "";
      req.on("data", (d) => (b += d));
      req.on("end", () => {
        const schluessel = req.headers["idempotency-key"] as string | undefined;
        anStripe.push({ body: decodeURIComponent(b), schluessel });
        if (req.method === "GET" && req.url!.startsWith("/v1/refunds")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ object: "list", data: refundsListe, has_more: false, url: "/v1/refunds" }));
          return;
        }
        if (stripeKaputt) { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "kaputt" } })); return; }
        const erstattung = req.url === "/v1/refunds";
        const id = sitzungen.get(schluessel ?? "") ?? `${erstattung ? "re" : "cs"}_test_${sitzungen.size + 1}`;
        sitzungen.set(schluessel ?? "", id);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(erstattung ? { id, object: "refund", status: "succeeded", amount: 0 } : { id, object: "checkout.session", url: `https://checkout.stripe.test/${id}` }));
      });
    });
    await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
    const m = zahlungModul({
      env: { NODE_ENV: "production", STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WHSEC },
      stripeApi: { host: "127.0.0.1", port: (api.address() as AddressInfo).port, protocol: "http" },
    });
    modul = m;
    starte = m.starteZahlung;
    t = await testDb(DB, ["zahlung", "hoerer"]);
    k = await ladeKernel({
      manifeste: [m.manifest, hoerer], db: t.db, tenant: { module: { zahlung: TENANT, hoerer: {} } },
      log: (_s, n) => { logs.push(n); },
    });
    ctx = k.module.find((x) => x.manifest.name === "zahlung")!.kontext as ModulKontext<ZahlungConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    api?.close();
  });

  let ereignisNr = 0;
  const ereignis = (typ: string, sitzung: Record<string, unknown>, id = `evt_${++ereignisNr}`) =>
    JSON.stringify({ id, object: "event", type: typ, data: { object: { object: "checkout.session", ...sitzung } } });
  const webhook = (payload: string, signatur = Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC })) =>
    fetch(url + "/api/zahlung/webhook", { method: "POST", headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signatur }, body: payload });
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };
  const status = async (id: string) => (await admin(`SELECT status FROM zahlung.zahlungen WHERE id = '${id}'`, DB)).rows[0].status;

  test("Starten legt eine Checkout-Sitzung an; nochmal starten fragt Stripe nicht erneut", async () => {
    const a = await starte(ctx, { betragCent: 4990, referenz: "S-1" });
    assert.match(a.url, /^https:\/\/checkout\.stripe\.test\/cs_test_\d+$/);
    const b = await starte(ctx, { betragCent: 4990, referenz: "S-1" });
    assert.deepEqual(b, a);
    assert.equal(anStripe.length, 1);
    assert.equal(anStripe[0].schluessel, `zahlung-checkout-${a.id}`);
    for (const teil of ["unit_amount]=4990", "currency]=eur", `client_reference_id=${a.id}`, `metadata[zahlung_id]=${a.id}`, "success_url=https://shop.example/danke"]) {
      assert.ok(anStripe[0].body.includes(teil), teil);
    }
  });

  test("Stripe-Fehler: Zahlung bleibt offen, der nächste Versuch nimmt denselben Idempotency-Key", async () => {
    stripeKaputt = true;
    await assert.rejects(starte(ctx, { betragCent: 100, referenz: "S-2" }));
    stripeKaputt = false;
    const a = await starte(ctx, { betragCent: 100, referenz: "S-2" });
    const schl = anStripe.filter((x) => x.schluessel === `zahlung-checkout-${a.id}`);
    assert.ok(schl.length >= 2, "beide Versuche mit demselben Schlüssel");
    assert.equal(await status(a.id), "offen");
  });

  test("Webhook ohne, mit falscher oder alter Signatur → 400, nichts gebucht", async () => {
    const a = await starte(ctx, { betragCent: 990, referenz: "S-3" });
    const sitzung = a.url.split("/").pop()!;
    const p = ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 990, currency: "eur", metadata: { zahlung_id: a.id } });
    const ohne = await fetch(url + "/api/zahlung/webhook", { method: "POST", headers: { "content-type": "application/json" }, body: p });
    assert.equal(ohne.status, 400);
    assert.equal((await webhook(p, Stripe.webhooks.generateTestHeaderString({ payload: p, secret: "whsec_falsch" }))).status, 400);
    const alt = Math.floor(Date.now() / 1000) - 600;
    assert.equal((await webhook(p, Stripe.webhooks.generateTestHeaderString({ payload: p, secret: WHSEC, timestamp: alt }))).status, 400);
    // Signatur passt, Body verändert
    const sig = Stripe.webhooks.generateTestHeaderString({ payload: p, secret: WHSEC });
    assert.equal((await webhook(p.replace("990", "1"), sig)).status, 400);
    assert.equal(await status(a.id), "offen");
  });

  test("gleicher Webhook zweimal = ein Event; spätes expired nach bezahlt ändert nichts", async () => {
    const a = await starte(ctx, { betragCent: 2500, referenz: "S-4" });
    const sitzung = a.url.split("/").pop()!;
    const p = ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 2500, currency: "eur", metadata: { zahlung_id: a.id } });
    assert.equal((await webhook(p)).status, 200);
    assert.equal((await webhook(p)).status, 200);
    assert.equal((await webhook(ereignis("checkout.session.expired", { id: sitzung, metadata: { zahlung_id: a.id } }))).status, 200);
    await warte(() => eingegangen.length > 0);
    await new Promise((r) => setTimeout(r, 500));
    await k.queue!.verteilen();
    assert.deepEqual(eingegangen, [{ zahlungId: a.id, referenz: "S-4", betragCent: 2500, waehrung: "EUR" }]);
    assert.equal(await status(a.id), "bezahlt");
    assert.equal(fehlgeschlagen.length, 0);
  });

  test("completed ohne bezahlt wartet; async_payment_failed → fehlgeschlagen", async () => {
    const a = await starte(ctx, { betragCent: 3000, referenz: "S-5" });
    const sitzung = a.url.split("/").pop()!;
    const s = { id: sitzung, amount_total: 3000, currency: "eur", metadata: { zahlung_id: a.id } };
    assert.equal((await webhook(ereignis("checkout.session.completed", { ...s, payment_status: "unpaid" }))).status, 200);
    assert.equal(await status(a.id), "offen");
    assert.equal((await webhook(ereignis("checkout.session.async_payment_failed", { ...s, payment_status: "unpaid" }))).status, 200);
    assert.equal(await status(a.id), "fehlgeschlagen");
    await warte(() => fehlgeschlagen.length > 0);
    assert.deepEqual(fehlgeschlagen, [{ zahlungId: a.id, referenz: "S-5" }]);
  });

  test("falscher Betrag, fremde Sitzung, unbekannte Ereignisse: nichts gebucht, 200", async () => {
    const a = await starte(ctx, { betragCent: 1000, referenz: "S-6" });
    const sitzung = a.url.split("/").pop()!;
    assert.equal((await webhook(ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 1, currency: "eur", metadata: { zahlung_id: a.id } }))).status, 200);
    assert.equal((await webhook(ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 1000, currency: "usd", metadata: { zahlung_id: a.id } }))).status, 200);
    assert.equal((await webhook(ereignis("checkout.session.completed", { id: "cs_fremd", payment_status: "paid", amount_total: 1000, currency: "eur", metadata: { zahlung_id: a.id } }))).status, 200);
    assert.equal((await webhook(ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 1000, currency: "eur", metadata: { zahlung_id: "kaputt" } }))).status, 200);
    assert.equal((await webhook(ereignis("invoice.paid", { id: "in_1" }))).status, 200);
    assert.equal(await status(a.id), "offen");
    assert.ok(logs.some((l) => l.includes("Betrag vom Anbieter passt nicht")));
    assert.ok(logs.some((l) => l.includes("unbekannter Sitzung")));
  });

  test("Erstattung über Stripe: payment_intent aus dem Webhook, Idempotency-Key, Fehler bleibt offen, Abgleich holt nach", async () => {
    const a = await starte(ctx, { betragCent: 5000, referenz: "S-7" });
    const sitzung = a.url.split("/").pop()!;
    await webhook(ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 5000, currency: "eur", payment_intent: "pi_7", metadata: { zahlung_id: a.id } }));
    assert.equal(await status(a.id), "bezahlt");
    const r1 = await modul.erstatte(ctx, null, a.id, { betragCent: 1000, grund: "Kulanz", schluessel: "s7-1", quelle: "admin" });
    assert.equal(r1.status, "erledigt");
    const anfrage = anStripe.at(-1)!;
    assert.equal(anfrage.schluessel, `zahlung-erstattung-${r1.id}`);
    assert.ok(anfrage.body.includes("payment_intent=pi_7") && anfrage.body.includes("amount=1000"), anfrage.body);
    stripeKaputt = true;
    const r2 = await modul.erstatte(ctx, null, a.id, { betragCent: 500, grund: "Kulanz", schluessel: "s7-2", quelle: "admin" });
    assert.equal(r2.status, "offen");
    stripeKaputt = false;
    await modul.abgleichen(ctx);
    const st = await admin(`SELECT status FROM zahlung.erstattungen WHERE id = '${r2.id}'`, DB);
    assert.equal(st.rows[0].status, "erledigt");
    assert.equal(anStripe.filter((x) => x.schluessel === `zahlung-erstattung-${r2.id}`).length, 2, "Wiederholung mit demselben Schlüssel");
    await warte(() => erstattet.filter((e) => e.zahlungId === a.id).length >= 2);
  });

  test("Abgleich: im Dashboard angelegte Erstattung wird einmal als extern gebucht, fremde payment_intents ignoriert", async () => {
    const a = await starte(ctx, { betragCent: 800, referenz: "S-8" });
    const sitzung = a.url.split("/").pop()!;
    await webhook(ereignis("checkout.session.completed", { id: sitzung, payment_status: "paid", amount_total: 800, currency: "eur", payment_intent: "pi_8", metadata: { zahlung_id: a.id } }));
    const jetzt = Math.floor(Date.now() / 1000);
    refundsListe.push(
      { id: "re_dash_1", object: "refund", amount: 800, payment_intent: "pi_8", status: "succeeded", created: jetzt },
      { id: "re_fremd", object: "refund", amount: 100, payment_intent: "pi_unbekannt", status: "succeeded", created: jetzt },
    );
    await modul.abgleichen(ctx);
    await modul.abgleichen(ctx);
    const e = await admin(`SELECT quelle, status, betrag_cent, anbieter_id FROM zahlung.erstattungen WHERE zahlung_id = '${a.id}'`, DB);
    assert.deepEqual(e.rows, [{ quelle: "extern", status: "erledigt", betrag_cent: 800, anbieter_id: "re_dash_1" }]);
    assert.equal((await admin("SELECT count(*)::int AS n FROM zahlung.erstattungen WHERE anbieter_id = 're_fremd'", DB)).rows[0].n, 0);
    await warte(() => erstattet.some((x) => x.zahlungId === a.id && x.quelle === "extern"));
  });
});
