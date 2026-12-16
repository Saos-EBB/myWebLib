// N-bestellung, Akzeptanztest 17: Durchlauf mit den echten Modulen katalog + medien + zahlung (fake) + rechnungen + bestellung.
// Liegt in bin/, weil kein Modul ein anderes importieren darf (Strukturtest k02), auch nicht in Tests.
// Produkt anlegen -> Checkout -> Testkasse bezahlen -> Rechnung mit Summe = gesamt_cent, Bestand gebucht, Bestellung bezahlt.
// Braucht KERNEL_TEST_PG (Superuser-URL) und gebaute Module (npm run build -w module).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

process.env.NODE_ENV = "test"; // Testkasse (Anbieter fake) läuft nur mit development oder test
const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const kernel = require(join(wurzel, "packages/kernel/dist/index.js"));
const { admin, testDb, TEST_PG } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const modul = (n) => require(join(wurzel, "module", n, "dist/index.js")).default;
const [katalog, medien, zahlung, rechnungen, bestellung] = ["katalog", "medien", "zahlung", "rechnungen", "bestellung"].map(modul);

const DB = "bestellung_durchlauf";
const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";

describe("bestellung: Durchlauf mit echten Modulen", { skip }, () => {
  let t, k, host, url;
  const trocken = new kernel.Trockenlauf();
  const api = (pfad, methode = "GET", body, kopf = {}) => fetch(url + pfad, {
    method: methode, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...kopf }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = async (s) => (await admin(s, DB)).rows;
  const warte = async (bis) => {
    for (let i = 0; i < 200; i++) { await k.queue.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.fail("Zeitüberschreitung");
  };

  before(async () => {
    t = await testDb(DB, ["katalog", "medien", "zahlung", "rechnungen", "bestellung"]);
    const tenant = { module: {
      medien: {}, katalog: { waehrung: "EUR", steuersaetze: [20] }, zahlung: { anbieter: "fake" },
      rechnungen: { firma: { name: "Muster GmbH", adresse: "Hauptstraße 1, 1010 Wien" } },
      bestellung: { gastCheckout: true, versandarten: [{ id: "post", name: "Post", preisCent: 490, steuersatz: 20 }], linkTage: 30, rate: { checkoutMax: 1000, leseMax: 1000 } },
    } };
    k = await kernel.ladeKernel({ manifeste: [medien, katalog, zahlung, rechnungen, bestellung], tenant, env: { BESTELLUNG_LINK_SCHLUESSEL: "d".repeat(40) }, db: t.db, mailTransport: trocken, log: () => {} });
    host = kernel.erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => (req.headers["x-test"] === "admin" ? { id: "00000000-0000-4000-8000-0000000000a1", rechte: new Set(["katalog.bearbeiten", "bestellung.verwalten", "bestellung.rabatte", "rechnungen.lesen"]) } : null) });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => { await host?.stoppen(); await k?.stoppen(); await t?.abraeumen(); });

  test("Produkt anlegen, bestellen, in der Testkasse bezahlen: Bestellung bezahlt, Rechnung = gesamt_cent, Bestand gebucht, Versand verschickt", async () => {
    const p = await api("/api/katalog/produkte", "POST", { sku: "D-1", titel: "Teetasse", kategorie: "Tassen", preisCent: 1250, steuersatz: 20, bestand: 5 }, { "x-test": "admin" });
    assert.equal(p.status, 201, JSON.stringify(await p.clone().json()));
    const produkt = await p.json();
    await api("/api/bestellung/rabatte", "POST", { code: "DURCH10", prozent: 10 }, { "x-test": "admin" }).then(async (r) => assert.equal(r.status, 201, JSON.stringify(await r.json())));
    const c = await api("/api/bestellung/checkout", "POST", {
      positionen: [{ produktId: produkt.id, variantenId: null, menge: 2 }], versandart: "post", rabattcode: "durch10", name: "Anna Muster", email: "anna@example.at", lieferadresse: "Weg 1, 4020 Linz",
    }, { "idempotency-key": "durchlauf-schluessel-1" });
    const j = await c.json();
    assert.equal(c.status, 201, JSON.stringify(j));
    assert.match(j.zahlungUrl, /^\/zahlung\/fake\/[0-9a-f-]{36}$/);
    const b = (await sql(`SELECT status, gesamt_cent, rabatt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0];
    assert.deepEqual(b, { status: "offen", gesamt_cent: 2500 - 250 + 490, rabatt_cent: 250 });
    assert.equal((await sql(`SELECT bestand FROM katalog.produkte WHERE id = '${produkt.id}'`))[0].bestand, 5, "vor der Zahlung ist nichts gebucht");
    const zahlungId = j.zahlungUrl.split("/").pop();
    assert.equal((await api(`/api/zahlung/fake/${zahlungId}/bezahlen`, "POST")).status, 200);
    await warte(async () => (await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status === "bezahlt");
    await warte(async () => (await sql(`SELECT count(*)::int AS n FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0].n === 1);
    const r = (await sql(`SELECT brutto_cent FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0];
    assert.equal(r.brutto_cent, b.gesamt_cent, "Summe der Rechnung = gesamt_cent");
    await warte(async () => (await sql(`SELECT bestand FROM katalog.produkte WHERE id = '${produkt.id}'`))[0].bestand === 3);
    // Status per Link, Versand
    const token = new URL(j.link, "http://x").searchParams.get("token");
    const ansicht = await (await api("/api/bestellung/ansehen", "POST", { token })).json();
    assert.equal(ansicht.status, "bezahlt");
    assert.equal(ansicht.gesamtCent, b.gesamt_cent);
    assert.equal((await api(`/api/bestellung/${j.id}/versendet`, "POST", { sendungsnummer: "AT-1" }, { "x-test": "admin" })).status, 200);
    await k.mail.versand.versenden();
    const betreffe = trocken.gesendet.filter((m) => m.an === "anna@example.at").map((m) => m.betreff);
    assert.ok(betreffe.some((x) => /Deine Bestellung/.test(x)), betreffe.join("|"));
    assert.ok(betreffe.some((x) => /unterwegs/.test(x)), betreffe.join("|"));
    // Wiederholter Checkout mit gleichem Schlüssel: dieselbe Bestellung, bezahlt → keine neue Zahlung
    const wieder = await api("/api/bestellung/checkout", "POST", {
      positionen: [{ produktId: produkt.id, variantenId: null, menge: 2 }], versandart: "post", rabattcode: "durch10", name: "Anna Muster", email: "anna@example.at", lieferadresse: "Weg 1, 4020 Linz",
    }, { "idempotency-key": "durchlauf-schluessel-1" });
    assert.equal((await wieder.json()).id, j.id);
    assert.equal((await sql("SELECT count(*)::int AS n FROM bestellung.bestellungen"))[0].n, 1);
  });
});
