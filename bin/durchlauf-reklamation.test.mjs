// N-reklamation, Akzeptanztest 14: Durchlauf mit den echten Modulen medien + katalog + zahlung (fake) + bestellung + reklamation.
// Liegt in bin/, weil kein Modul ein anderes importieren darf (Strukturtest k02), auch nicht in Tests.
// Checkout -> Testkasse bezahlen -> Fall über den Bestell-Link -> erstatten -> zahlung.erstattet -> Fall erstattet, Bestellung erstattet_cent erhöht;
// zweiter Fall über den Rest -> Bestellung ganz erstattet.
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
const [medien, katalog, zahlung, bestellung, reklamation] = ["medien", "katalog", "zahlung", "bestellung", "reklamation"].map(modul);

const DB = "reklamation_durchlauf";
const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";

describe("reklamation: Durchlauf mit echten Modulen", { skip }, () => {
  let t, k, host, url;
  const trocken = new kernel.Trockenlauf();
  const TEAM = { "x-test": "team" };
  const api = (pfad, methode = "GET", body, kopf = {}) => fetch(url + pfad, {
    method: methode, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...kopf }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = async (s) => (await admin(s, DB)).rows;
  const warte = async (bis) => {
    for (let i = 0; i < 200; i++) { await k.queue.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.fail("Zeitüberschreitung");
  };

  before(async () => {
    t = await testDb(DB, ["medien", "katalog", "zahlung", "bestellung", "reklamation"]);
    const tenant = { module: {
      medien: {}, katalog: { waehrung: "EUR", steuersaetze: [20] }, zahlung: { anbieter: "fake" },
      bestellung: { gastCheckout: true, versandarten: [{ id: "post", name: "Post", preisCent: 490, steuersatz: 20 }], linkTage: 30, rate: { checkoutMax: 1000, leseMax: 1000 } },
      reklamation: { fristTage: 30, rate: { schreibenMax: 1000, leseMax: 1000 } },
    } };
    k = await kernel.ladeKernel({ manifeste: [medien, katalog, zahlung, bestellung, reklamation], tenant, env: { BESTELLUNG_LINK_SCHLUESSEL: "d".repeat(40) }, db: t.db, mailTransport: trocken, log: () => {} });
    host = kernel.erstelleHost({
      router: k.router, log: () => {},
      authentifiziere: async (req) => (req.headers["x-test"] === "team" ? { id: "00000000-0000-4000-8000-0000000000a1", rechte: new Set(["katalog.bearbeiten", "bestellung.verwalten", "reklamation.bearbeiten", "zahlung.erstatten"]) } : null),
    });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => { await host?.stoppen(); await k?.stoppen(); await t?.abraeumen(); });

  test("Bestellen, bezahlen, über den Bestell-Link reklamieren, erstatten: Fall erstattet, Bestellung erstattet_cent, zweiter Fall über den Rest macht die Bestellung erstattet", async () => {
    const p = await api("/api/katalog/produkte", "POST", { sku: "R-1", titel: "Teetasse", kategorie: "Tassen", preisCent: 1250, steuersatz: 20, bestand: 5 }, TEAM);
    assert.equal(p.status, 201, JSON.stringify(await p.clone().json()));
    const produkt = await p.json();
    const c = await api("/api/bestellung/checkout", "POST", {
      positionen: [{ produktId: produkt.id, variantenId: null, menge: 2 }], versandart: "post", name: "Anna Muster", email: "anna@example.at", lieferadresse: "Weg 1, 4020 Linz",
    }, { "idempotency-key": "durchlauf-reklamation-1" });
    const j = await c.json();
    assert.equal(c.status, 201, JSON.stringify(j));
    const token = new URL(j.link, "http://x").searchParams.get("token");
    const melden = (extra = {}, tok = token) => api("/api/reklamation", "POST", { token: tok, grund: "beschaedigt", beschreibung: "Eine Tasse kam gesprungen an.", ...extra });

    // unbezahlt: nicht reklamierbar; fremder Token: 404
    const frueh = await melden();
    assert.equal(frueh.status, 409);
    assert.equal((await frueh.json()).fehler.details.grund, "nicht_reklamierbar");
    assert.equal((await melden({}, `${token}x`)).status, 404);

    const zahlungId = j.zahlungUrl.split("/").pop();
    assert.equal((await api(`/api/zahlung/fake/${zahlungId}/bezahlen`, "POST")).status, 200);
    await warte(async () => (await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status === "bezahlt");
    const gesamt = (await sql(`SELECT gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].gesamt_cent;
    assert.equal(gesamt, 2990);

    // Fall über den Bestell-Link
    const r = await melden();
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
    const fall = (await r.json()).id;
    const a = await (await api("/api/reklamation/ansehen", "POST", { token })).json();
    assert.equal(a.faelle.length, 1);
    assert.equal(a.faelle[0].status, "offen");
    assert.equal((await melden()).status, 409, "eine offene Meldung je Bestellung");

    // erstatten -> zahlung erstattet -> zahlung.erstattet -> Fall erstattet, Bestellung zählt mit
    assert.equal((await api(`/api/reklamation/${fall}/erstatten`, "POST", { betragCent: 1000, notiz: "Tasse kaputt" }, TEAM)).status, 202);
    assert.equal((await api(`/api/reklamation/${fall}/erstatten`, "POST", { betragCent: 1000 }, TEAM)).status, 409, "nur einmal pro Fall");
    await warte(async () => (await sql(`SELECT status FROM reklamation.faelle WHERE id = '${fall}'`))[0].status === "erstattet");
    assert.equal((await sql(`SELECT erstattet_cent FROM reklamation.faelle WHERE id = '${fall}'`))[0].erstattet_cent, 1000);
    await warte(async () => (await sql(`SELECT erstattet_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].erstattet_cent === 1000);
    assert.equal((await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status, "bezahlt");
    const nach = await (await api("/api/reklamation/ansehen", "POST", { token })).json();
    assert.equal(nach.bestellung.erstattetCent, 1000);
    assert.equal(nach.faelle[0].erstattetCent, 1000);

    // zweiter Fall (der erste ist erstattet, nicht mehr offen): höchstens der Rest, dann ganz erstattet
    const r2 = await melden({ grund: "sonstiges", beschreibung: "Auch die zweite Tasse ist beschädigt." });
    assert.equal(r2.status, 201, JSON.stringify(await r2.clone().json()));
    const fall2 = (await r2.json()).id;
    const zuViel = await api(`/api/reklamation/${fall2}/erstatten`, "POST", { betragCent: 1991 }, TEAM);
    assert.equal(zuViel.status, 400);
    assert.equal((await zuViel.json()).fehler.details.hoechstens, 1990);
    assert.equal((await api(`/api/reklamation/${fall2}/erstatten`, "POST", { betragCent: 1990 }, TEAM)).status, 202);
    await warte(async () => (await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status === "erstattet");
    assert.equal((await sql(`SELECT erstattet_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].erstattet_cent, 2990);
    await warte(async () => (await sql(`SELECT status FROM reklamation.faelle WHERE id = '${fall2}'`))[0].status === "erstattet");
    // ganz erstattet: keine weitere Reklamation
    assert.equal((await api("/api/reklamation/ansehen", "POST", { token })).status, 200);
    const nochmal = await melden();
    assert.equal(nochmal.status, 409);
    assert.equal((await nochmal.json()).fehler.details.grund, "nicht_reklamierbar");
    assert.equal((await api(`/api/reklamation/${fall2}/abschliessen`, "POST", { ergebnis: "Beide Tassen erstattet." }, TEAM)).status, 200);
  });
});
