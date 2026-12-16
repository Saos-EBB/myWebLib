// U-s2, Akzeptanztests 10, 13, 14: S2-Kunden halde, kern, zirbn laufen nur aus Kernel + Modulen (echte Module, zahlung fake).
// Je Kunde: tenant.json + NUR HIER gesetzte Ersatzwerte für die Saos-Felder (Steuersätze, Versandsteuer, Link-Tage, Pfandsteuer) →
// Datenschritt (bin/s2-umstellen-lib.mjs) → Startseite mit Kaufen-Block → Variante und Zubehör in den Warenkorb → Kasse → Testkasse
// → bezahlt, Rechnung Σ = gesamt, Inhaber-Mail, Verwaltung „Versendet“. Mit der echten tenant.json (ohne Testwerte): Kasse 409
// nicht_eingerichtet, Seite und Smoke grün. Braucht KERNEL_TEST_PG und gebaute Module (npm run build -w module).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.NODE_ENV = "test"; // Testkasse (Anbieter fake) läuft nur mit development oder test
const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const kernel = require(join(wurzel, "packages/kernel/dist/index.js"));
const { admin, testDb, TEST_PG } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const { loeseAufgabe } = await import(join(wurzel, "packages/web/dist/altcha.js"));
const { manifeste } = await import("./kernel-module.mjs");
const { uebertrage, versandAusClient, startSeiteAusClient, katalogAusClient } = await import("./s2-umstellen-lib.mjs");
const { variants } = require(join(wurzel, "packages/core/dist/index.js"));

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const KUNDEN = ["halde", "kern", "zirbn"];
const lies = (slug, datei) => JSON.parse(readFileSync(join(wurzel, "clients", slug, datei), "utf8"));
const OWNER = { email: "owner@example.at", passwort: "owner-passwort-1" };
const json = { "content-type": "application/json" };

/** Testwerte, kein Kundenwert: nur in diesem Test gesetzt, damit die Kasse läuft. */
function mitTestwerten(tenant, client) {
  const t = structuredClone(tenant);
  t.module.katalog = { ...t.module.katalog, steuersaetze: [20] };
  t.module.bestellung = {
    ...t.module.bestellung,
    versandarten: [{ ...versandAusClient(client), steuersatz: 20 }], linkTage: 30, pfandSteuersatz: 20, rate: { checkoutMax: 1000, leseMax: 1000 },
  };
  t.module.rechnungen = { firma: { name: "Testfirma (Testwert, kein Kundenwert)", adresse: "Teststraße 1, 1010 Wien" } };
  t.module.konto = { hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
  return t;
}

for (const slug of KUNDEN) {
  describe(`S2-Kunde ${slug} auf dem Kernel`, { skip }, () => {
    const client = lies(slug, "client.json");
    const original = lies(slug, "tenant.json");
    const DB = `s2_durchlauf_${slug}`;
    const env = { BESTELLUNG_LINK_SCHLUESSEL: "d".repeat(40), KERNEL_ALTCHA_SCHLUESSEL: "a".repeat(40), SETUP_TOKEN: "s".repeat(40) };
    let t, k, host, url, cookie, trocken, kRoh, hostRoh, urlRoh;
    const api = (basis, pfad, methode = "GET", body, kopf = {}) => fetch(basis + pfad, {
      method: methode, headers: { ...(body === undefined ? {} : json), ...kopf }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sql = async (s) => (await admin(s, DB)).rows;
    const admApi = async (methode, pfad, body) => {
      const r = await fetch(url + pfad, { method: methode, headers: { cookie, ...(body === undefined ? {} : json) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const warte = async (bis) => {
      for (let i = 0; i < 200; i++) { await k.queue.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
      assert.fail("Zeitüberschreitung");
    };
    const rollen = ["web_kit", "katalog", "medien", "zahlung", "rechnungen", "bestellung", "inhalte", ...(client.modules.includes("contact") ? ["kontakt"] : []), ...(client.modules.includes("newsletter") ? ["newsletter"] : [])];

    before(async () => {
      t = await testDb(DB, rollen);
      trocken = new kernel.Trockenlauf();
      k = await kernel.ladeKernel({ manifeste, tenant: mitTestwerten(original, client), env, db: t.db, queue: true, mailTransport: trocken, log: (s, m, d) => { if (process.env.DEBUG_T && s !== "info") console.error(s, m, JSON.stringify(d)); } });
      host = kernel.erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: k.authentifiziere });
      url = `http://127.0.0.1:${(await host.starten(0)).port}`;
      assert.equal((await api(url, "/api/konto/setup", "POST", { ...OWNER, name: "owner" }, { "x-setup-token": env.SETUP_TOKEN })).status, 201);
      const r = await api(url, "/api/konto/anmelden", "POST", OWNER);
      cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    });
    after(async () => {
      await host?.stoppen(); await hostRoh?.stoppen();
      await k?.stoppen(); await kRoh?.stoppen();
      await t?.abraeumen();
    });

    test("Datenschritt: Produkte, Varianten wie variants(), Pfand, Seite, Rechtstexte; zweiter Lauf schreibt nichts", async () => {
      const soll = katalogAusClient(client);
      assert.deepEqual(soll.flatMap((p) => p.varianten.map((v) => v.sku)), client.products.flatMap((p) => ((p.options ?? []).length ? variants(p).map((v) => v.sku) : [])));
      const erwarteteVarianten = { halde: 4, kern: 12, zirbn: 4 }[slug];
      assert.equal(soll.reduce((a, p) => a + p.varianten.length, 0), erwarteteVarianten);
      assert.equal(client.products.length, { halde: 1, kern: 5, zirbn: 1 }[slug]);
      const b1 = await uebertrage(client, admApi, { steuersatz: 20 });
      assert.deepEqual([b1.katalog, b1.produkte, b1.varianten, b1.seite, b1.rechtstexte], ["geschrieben", client.products.length, erwarteteVarianten, "geschrieben", 2]);
      assert.deepEqual(b1.ausgelassen, ["page.footer: Fußzeile (Layout)"], "ausgelassen nur Layout-Teile");
      const vorher = (await sql("SELECT count(*)::int AS n, max(geaendert) AS g FROM katalog.produkte"))[0];
      const audit = (await sql("SELECT count(*)::int AS n FROM kernel.audit"))[0].n;
      const b2 = await uebertrage(client, admApi, { steuersatz: 20 });
      assert.deepEqual([b2.produkte, b2.varianten, b2.seite, b2.rechtstexte], [0, 0, "unveraendert", 0], `zweiter Lauf ändert nichts: ${JSON.stringify(b2)}`);
      assert.deepEqual((await sql("SELECT count(*)::int AS n, max(geaendert) AS g FROM katalog.produkte"))[0], vorher);
      assert.equal((await sql("SELECT count(*)::int AS n FROM kernel.audit"))[0].n, audit);
      // Pfand und Merkmale stehen in der DB
      const tray = (await sql("SELECT pfand_cent, optionen FROM katalog.produkte WHERE sku = 'tray'"))[0];
      if (slug === "zirbn") assert.equal(tray.pfand_cent, 600);
      assert.equal((await sql("SELECT count(*)::int AS n FROM katalog.varianten WHERE merkmale = '{}'::jsonb AND produkt_id IN (SELECT id FROM katalog.produkte WHERE jsonb_array_length(optionen) > 0)"))[0].n, 0);
    });

    test("Startseite (öffentlich) liefert die Kaufen-Blöcke; Kontaktformular nur mit Modul", async () => {
      const r = await api(url, "/api/inhalte/seiten/start");
      assert.equal(r.status, 200);
      const s = await r.json();
      const kaufen = s.bloecke[0].daten.schritte.flatMap((x) => x.bloecke ?? []).filter((b) => b.typ === "bestellung.kaufen");
      assert.ok(kaufen.length >= 1, "Kaufen-Block in der Bühne");
      assert.ok(kaufen.every((b) => b.daten.produkt === client.page.product));
      const ui = await (await api(url, "/api/kernel/ui")).json();
      assert.equal(ui.module.some((m) => m.name === "kontakt"), client.modules.includes("contact"), "kein kontakt-Modul, kein Formular, kein /admin/kontakt");
      assert.equal((await admApi("GET", "/api/kontakt/anfragen")).status, client.modules.includes("contact") ? 200 : 404);
      assert.equal((await api(url, "/katalog/" + client.page.product)).status, 200, "SSR-Produktseite");
    });

    test("Kauf-Durchlauf: Variante (und Zubehör) → Kasse → Testkasse → bezahlt, Rechnung Σ = gesamt, Inhaber-Mail, Versendet", async () => {
      const produkt = await (await api(url, `/api/katalog/produkte/${client.page.product}`)).json();
      const p = client.products.find((x) => x.slug === client.page.product);
      // Wunschvariante: letzter Wert je Option (kern: 32 GB / US / 4 TB, zirbn: Mischtray)
      const wahl = Object.fromEntries((p.options ?? []).map((o) => [o.key, o.values.at(-1).value]));
      const soll = (p.options ?? []).length ? variants(p).find((v) => Object.entries(wahl).every(([k2, w]) => v.attributes[k2] === w)) : null;
      const v = soll ? produkt.varianten.find((x) => x.sku === soll.sku) : null;
      assert.ok(!soll || v, "Variante gefunden");
      if (slug === "kern") assert.equal(v.preisCent, 189000, "32 GB / US / 4 TB = 1 890,00 €");
      const positionen = [{ produktId: produkt.id, variantenId: v?.id ?? null, menge: 1 }];
      if (slug === "kern") {
        const akku = await (await api(url, "/api/katalog/produkte/akku")).json();
        positionen.push({ produktId: akku.id, variantenId: null, menge: 2 });
      }
      const land = client.commerce.shippingCountries[0];
      const kasse = { positionen, versandart: "standard", name: "Anna Muster", email: "anna@example.at", lieferadresse: "Weg 1, 4020 Linz", land };
      const vorschau = await (await api(url, "/api/bestellung/vorschau", "POST", { positionen, versandart: "standard" })).json();
      const erwartet = (v?.preisCent ?? produkt.preisCent) + (slug === "kern" ? 2 * 8900 : 0);
      assert.equal(vorschau.warenwertCent, erwartet);
      assert.equal(vorschau.pfandCent ?? 0, slug === "zirbn" ? 600 : 0);
      assert.deepEqual(vorschau.lieferlaender, client.commerce.shippingCountries);
      assert.equal(vorschau.gesamtCent, erwartet + (slug === "zirbn" ? 600 : 0) + client.commerce.shippingCents);
      const c = await api(url, "/api/bestellung/checkout", "POST", kasse, { "idempotency-key": `s2-${slug}-schluessel-1` });
      const j = await c.json();
      assert.equal(c.status, 201, JSON.stringify(j));
      assert.equal((await sql(`SELECT gesamt_cent AS n FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].n, vorschau.gesamtCent);
      assert.equal((await sql(`SELECT land FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].land, land);
      assert.equal((await api(url, `/api/zahlung/fake/${j.zahlungUrl.split("/").pop()}/bezahlen`, "POST")).status, 200);
      await warte(async () => (await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status === "bezahlt");
      await warte(async () => (await sql(`SELECT count(*)::int AS n FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0].n === 1);
      assert.equal((await sql(`SELECT brutto_cent AS n FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0].n, vorschau.gesamtCent, "Σ Rechnung = gesamt");
      await k.mail.versand.versenden();
      const inhaber = trocken.gesendet.filter((m) => m.an === client.owner.email);
      assert.equal(inhaber.filter((m) => /Neue Bestellung/.test(m.betreff)).length, 1, "genau eine Inhaber-Mail");
      assert.match(inhaber.find((m) => /Neue Bestellung/.test(m.betreff)).text, new RegExp(`/admin/bestellung/${j.id}`));
      const token = new URL(j.link, "http://x").searchParams.get("token");
      assert.equal((await (await api(url, "/api/bestellung/ansehen", "POST", { token })).json()).status, "bezahlt");
      assert.equal((await admApi("POST", `/api/bestellung/${j.id}/versendet`, { sendungsnummer: "AT-1" })).status, 200);
      assert.equal((await sql(`SELECT status AS s FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].s, "versendet");
      // Katalog meldet sich nicht ein zweites Mal: derselbe Checkout (gleicher Schlüssel) legt nichts neu an
      const noch = await api(url, "/api/bestellung/checkout", "POST", kasse, { "idempotency-key": `s2-${slug}-schluessel-1` });
      assert.equal((await noch.json()).id, j.id);
    });

    test("Kontakt und Newsletter über den Altcha-Löser (nur mit Modul)", async () => {
      const loese = async () => loeseAufgabe(k.altcha.aufgabe(), { stueck: 2000 });
      if (client.modules.includes("contact")) {
        const r = await api(url, "/api/kontakt", "POST", { name: "Bea", email: "bea@example.at", nachricht: "Hallo" }, { "x-altcha": await loese() });
        assert.equal(r.status, 202);
        assert.equal((await api(url, "/api/kontakt", "POST", { name: "Bea", email: "bea@example.at", nachricht: "Hallo" })).status, 400, "ohne Altcha");
        assert.equal((await admApi("GET", "/api/kontakt/anfragen")).json.anfragen.length, 1);
      } else {
        assert.equal((await api(url, "/api/kontakt", "POST", { name: "Bea", email: "bea@example.at", nachricht: "Hallo" })).status, 404);
      }
      assert.equal((await api(url, "/api/newsletter/anmelden", "POST", { email: "carl@example.at" }, { "x-altcha": await loese() })).status, 202);
      await k.mail.versand.versenden();
      const m = trocken.gesendet.find((x) => x.an === "carl@example.at");
      assert.ok(m && /\/api\/newsletter\/bestaetigen\//.test(m.text), "Bestätigungsmail mit Link");
      assert.equal((await admApi("GET", "/api/newsletter/abonnenten")).json.abonnenten.length, 1);
    });

    test("mit der echten tenant.json (Saos-Werte null): Kasse 409 nicht_eingerichtet, Startseite und Smoke grün", async () => {
      kRoh = await kernel.ladeKernel({ manifeste, tenant: { ...original, module: { ...original.module, konto: { hibp: false, cookieUnsicher: true } } }, env, db: t.db, queue: false, log: () => {} });
      hostRoh = kernel.erstelleHost({ router: kRoh.router, altcha: kRoh.altcha, log: () => {}, authentifiziere: kRoh.authentifiziere });
      urlRoh = `http://127.0.0.1:${(await hostRoh.starten(0)).port}`;
      assert.deepEqual(original.module.katalog, { waehrung: "EUR", steuersaetze: null, bestandswarnungAb: null });
      assert.equal(original.module.bestellung.versandarten, null);
      assert.equal(original.module.bestellung.pfandSteuersatz, null);
      assert.equal((await api(urlRoh, "/api/inhalte/seiten/start")).status, 200);
      const produkt = await (await api(urlRoh, `/api/katalog/produkte/${client.page.product}`)).json();
      const r = await api(urlRoh, "/api/bestellung/vorschau", "POST", { positionen: [{ produktId: produkt.id, variantenId: null, menge: 1 }] });
      assert.equal(r.status, 409);
      assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
      const bericht = await kRoh.smoke();
      assert.equal(bericht.ok, true, JSON.stringify(bericht));
    });
  });
}
