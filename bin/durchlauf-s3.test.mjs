// U-s3: S3-Kunde maschenwerk läuft nur aus Kernel + Modulen (echte Module, zahlung fake).
// 1. Datenschritt (bin/s3-umstellen-lib.mjs) gegen eine Kopie der Demo-Daten des alten Shops (Fixture bin/s3-umstellen/fixtures, eigene DB):
//    Quelle bleibt unverändert, zweiter Lauf schreibt nichts, ohne Steuersätze (Saos) läuft der Rest.
//    maschenwerk ist Kleinunternehmer (U-s3b): keine Steuersätze nötig, Produkte mit Satz 0, Rechnung ohne USt mit Hinweis.
// 2. Kauf-Durchlauf mit den Testwerten NUR HIER (Versandpreis, linkTage, Frist): Produktseite mit Formular → Kasse mit Rabattcode → Testkasse →
//    bezahlt → Rechnung Σ = gesamt, Lieferschein mit Schlusssatz, Inhaber-Mail → versendet → Reklamation → Erstattung → Bewertung → Freigabe.
// 3. Mit der echten tenant.json (Saos-Werte null): Kasse und Reklamation 409 nicht_eingerichtet, Seiten und Smoke grün.
// Braucht KERNEL_TEST_PG und gebaute Module (npm run build -w module).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

process.env.NODE_ENV = "test"; // Testkasse (Anbieter fake) läuft nur mit development oder test
const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const kernel = require(join(wurzel, "packages/kernel/dist/index.js"));
const { admin, testDb, TEST_PG } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const pg = require("pg");
const { loeseAufgabe } = await import(join(wurzel, "packages/web/dist/altcha.js"));
const { manifeste } = await import("./kernel-module.mjs");
const { leseAlt, seitenUndRechtstexteAusOrdner, uebertrage } = await import("./s3-umstellen-lib.mjs");

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const ordner = join(wurzel, "clients", "maschenwerk");
const lies = (datei) => JSON.parse(readFileSync(join(ordner, datei), "utf8"));
const original = lies("tenant.json");
// Seiten und Rechtstexte aus den Dateien des Kunden (inhalte/, rechtstexte/); site.json und about.json gibt es seit U-loeschen nicht mehr
const { seiten, rechtstexte } = seitenUndRechtstexteAusOrdner(ordner);
const schlusssatz = original.module.rechnungen.lieferschein.schlusssatz;
const inhaberMail = original.module.bestellung.inhaberMail;
const FIXTURE = join(wurzel, "bin", "s3-umstellen", "fixtures");
const OWNER = { email: "owner@example.at", passwort: "owner-passwort-1" };
const json = { "content-type": "application/json" };
const DB = "s3_durchlauf_maschenwerk";
const ALT = "s3_alt_fixture";

const HINWEIS = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";

/** Testwerte, kein Kundenwert: nur in diesem Test gesetzt, damit Kasse und Reklamation laufen. Steuersätze gibt es nicht (Kleinunternehmer). */
function mitTestwerten(tenant) {
  const t = structuredClone(tenant);
  t.module.bestellung = { ...t.module.bestellung, versandarten: [{ id: "standard", name: "Versand", preisCent: 490 }, { id: "express", name: "Express", preisCent: null }], linkTage: 30, rate: { checkoutMax: 1000, leseMax: 1000 } };
  t.module.reklamation = { fristTage: 30, fristAb: "versand", rate: { schreibenMax: 1000, leseMax: 1000 } };
  t.module.konto = { hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
  return t;
}

/** Text aus einem PDF mit deflate-Strömen (pdfkit, Helvetica als Hex-Strings). */
function pdfText(buf) {
  const roh = buf.toString("latin1");
  const teile = [];
  for (const m of roh.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let inhalt;
    try { inhalt = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    for (const h of inhalt.match(/<[0-9a-f]+>/g) ?? []) teile.push(Buffer.from(h.slice(1, -1), "hex").toString("latin1"));
  }
  return teile.join("");
}

describe("S3-Kunde maschenwerk auf dem Kernel", { skip }, () => {
  const env = { BESTELLUNG_LINK_SCHLUESSEL: "d".repeat(40), KERNEL_ALTCHA_SCHLUESSEL: "a".repeat(40), SETUP_TOKEN: "s".repeat(40) };
  const rollen = ["web_kit", "katalog", "medien", "zahlung", "rechnungen", "bestellung", "inhalte", "kontakt", "newsletter", "reklamation", "bewertungen"];
  let t, k, host, url, cookie, kRoh, hostRoh, urlRoh;
  const trocken = new kernel.Trockenlauf();
  const api = (basis, pfad, methode = "GET", body, kopf = {}) => fetch(basis + pfad, {
    method: methode, headers: { ...(body === undefined ? {} : json), ...kopf }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = async (s, db = DB) => (await admin(s, db)).rows;
  const admApi = async (methode, pfad, body) => {
    const r = await fetch(url + pfad, { method: methode, headers: { cookie, ...(body === undefined ? {} : json) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const warte = async (bis) => {
    for (let i = 0; i < 200; i++) { await k.queue.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.fail("Zeitüberschreitung");
  };
  const altUrl = () => { const u = new URL(TEST_PG); u.pathname = `/${ALT}`; return u.toString(); };
  const sumAlt = async () => (await sql(
    "SELECT md5(coalesce((SELECT string_agg(p::text, '|' ORDER BY sku) FROM shop_products p), '') || coalesce((SELECT string_agg(v::text, '|' ORDER BY product_id, label) FROM shop_product_variants v), '') || coalesce((SELECT string_agg(c::text, '|' ORDER BY code) FROM shop_discount_codes c), '')) AS s", ALT))[0].s;
  const liesAlt = async () => { const c = new pg.Client({ connectionString: altUrl() }); await c.connect(); try { return await leseAlt(c); } finally { await c.end(); } };

  before(async () => {
    await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`);
    await admin(`CREATE DATABASE ${ALT}`);
    for (const f of ["alt-schema.sql", "demo-alt.sql"]) await admin(readFileSync(join(FIXTURE, f), "utf8"), ALT);
    // ein Rabattcode, wie ihn die Inhaberin in der alten Verwaltung angelegt hätte (die Seeds haben keinen)
    await admin("INSERT INTO shop_discount_codes (code, percent_off, min_order_cents, max_uses) VALUES ('WILLKOMMEN', 10, 2000, 100)", ALT);
    t = await testDb(DB, rollen);
    k = await kernel.ladeKernel({ manifeste, tenant: mitTestwerten(original), env, db: t.db, queue: true, mailTransport: trocken, log: (s, m, d) => { if (process.env.DEBUG_T && s !== "info") console.error(s, m, JSON.stringify(d)); } });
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
    await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`);
  });

  const daten = () => ({ alt: null, seiten, rechtstexte });

  test("Fixture ist eine Kopie der Demo-Daten: 10 Artikel, 9 Varianten, Preise brutto in Cent", async () => {
    const alt = await liesAlt();
    assert.equal(alt.produkte.length, 10);
    assert.equal(alt.varianten.length, 9);
    assert.equal(alt.codes.length, 1);
    assert.equal(alt.produkte.find((p) => p.sku === "CARD-HAFER").price_cents, 12900);
  });

  test("ohne Steuersätze (Saos): Katalog übersprungen, Seiten und Rechtstexte geschrieben, Bericht ohne E-Mail-Adressen", async () => {
    const zeilen = [];
    const alt = await liesAlt();
    const b = await uebertrage({ ...daten(), alt }, admApi, { steuersaetze: null, steuersatz: "quelle", log: (x) => zeilen.push(x) });
    assert.deepEqual([b.katalog, b.produkte, b.varianten, b.rabatte, b.seiten, b.rechtstexte], ["uebersprungen", 0, 0, 0, 5, 3]);
    assert.match(zeilen.join("\n"), /Steuersätze fehlen \(Saos\)/);
    assert.equal((await sql("SELECT count(*)::int AS n FROM katalog.produkte"))[0].n, 0);
    assert.doesNotMatch(JSON.stringify(b) + zeilen.join("\n"), /@/, "keine Personendaten im Bericht");
    for (const [pfad, status] of [["start", 200], ["ueber-mich", 200], ["anfrage", 200], ["widerruf", 200], ["versand", 200], ["gibt-es-nicht", 404]]) assert.equal((await api(url, `/api/inhalte/seiten/${pfad}`)).status, status, pfad);
    for (const art of ["impressum", "datenschutz", "agb"]) assert.equal((await api(url, `/dsgvo/${art}`)).status, 200, art);
  });

  test("Satz nicht in den Steuersätzen des Mandanten: Produkte übersprungen, nichts erfunden", async () => {
    const alt = await liesAlt();
    const b = await uebertrage({ ...daten(), alt }, admApi, { steuersaetze: [0, 20], steuersatz: "quelle" });
    assert.deepEqual([b.produkte, b.rabatte], [0, 1], "Rabattcodes hängen nicht am Steuersatz");
    assert.equal(b.uebersprungen.filter((x) => /Steuersatz 19 steht nicht/.test(x)).length, 10);
    assert.equal((await sql("SELECT count(*)::int AS n FROM katalog.produkte"))[0].n, 0);
  });

  test("Datenschritt (Kleinunternehmer, ohne Steuersätze): 10 Produkte, 9 Varianten, Preise, Bestand und Fertigungszeit gleich, Satz 0; Rabattcode; zweiter Lauf ändert nichts; Quelle unverändert", async () => {
    const vorher = await sumAlt();
    const alt = await liesAlt();
    const b1 = await uebertrage({ ...daten(), alt }, admApi, { steuersaetze: null, steuersatz: null, kleinunternehmer: true });
    assert.deepEqual([b1.katalog, b1.produkte, b1.varianten, b1.rabatte, b1.seiten, b1.rechtstexte], ["geschrieben", 10, 9, 0, 0, 0], JSON.stringify(b1));
    const neu = await sql("SELECT sku, slug, preis_cent, bestand, aktiv, fertigung_tage, steuersatz::float8 AS satz FROM katalog.produkte ORDER BY sku");
    for (const p of alt.produkte) {
      const n = neu.find((x) => x.sku === p.sku);
      assert.deepEqual([n.preis_cent, n.bestand, n.aktiv, n.satz, n.fertigung_tage], [p.price_cents, p.stock, p.active, 0, p.stock === null ? p.production_days : null], p.sku);
    }
    assert.deepEqual(neu.filter((x) => x.fertigung_tage).map((x) => [x.sku, x.fertigung_tage]), [["ACC-BUCKET", 7], ["CARD-HAFER", 28], ["TASCHE-MARKT", 5], ["TOP-SONNE", 14]]);
    const vs = await sql("SELECT p.sku, v.label, v.aufpreis_cent, v.bestand FROM katalog.varianten v JOIN katalog.produkte p ON p.id = v.produkt_id ORDER BY p.sku, v.position");
    assert.equal(vs.length, 9);
    assert.deepEqual(vs.find((v) => v.sku === "CARD-HAFER" && v.label === "L/XL"), { sku: "CARD-HAFER", label: "L/XL", aufpreis_cent: 1000, bestand: null });
    assert.equal((await sql("SELECT prozent, mindestwert_cent FROM bestellung.rabattcodes WHERE code = 'WILLKOMMEN'"))[0].prozent, 10);

    const stand = (await sql("SELECT count(*)::int AS n, max(geaendert) AS g FROM katalog.produkte"))[0];
    const audit = (await sql("SELECT count(*)::int AS n FROM kernel.audit"))[0].n;
    const b2 = await uebertrage({ ...daten(), alt: await liesAlt() }, admApi, { steuersaetze: null, steuersatz: null, kleinunternehmer: true });
    assert.deepEqual([b2.produkte, b2.varianten, b2.rabatte, b2.seiten, b2.rechtstexte], [0, 0, 0, 0, 0], `zweiter Lauf ändert nichts: ${JSON.stringify(b2)}`);
    assert.deepEqual((await sql("SELECT count(*)::int AS n, max(geaendert) AS g FROM katalog.produkte"))[0], stand);
    assert.equal((await sql("SELECT count(*)::int AS n FROM kernel.audit"))[0].n, audit, "auch kein Audit-Eintrag");
    assert.equal(await sumAlt(), vorher, "Quelle unverändert (Prüfsumme)");
    // eine Änderung in der Quelle kommt beim nächsten Lauf an (Preis), sonst nichts
    await admin("UPDATE shop_products SET price_cents = 6100 WHERE sku = 'TOP-SONNE'", ALT);
    const b3 = await uebertrage({ ...daten(), alt: await liesAlt() }, admApi, { steuersaetze: null, steuersatz: null, kleinunternehmer: true });
    assert.deepEqual([b3.produkte, b3.varianten], [1, 0]);
    assert.equal((await sql("SELECT preis_cent FROM katalog.produkte WHERE sku = 'TOP-SONNE'"))[0].preis_cent, 6100);
    await admin("UPDATE shop_products SET price_cents = 6900 WHERE sku = 'TOP-SONNE'", ALT);
    await uebertrage({ ...daten(), alt: await liesAlt() }, admApi, { steuersaetze: null, steuersatz: null, kleinunternehmer: true });
  });

  test("Kauf-Durchlauf: Produktseite mit Formular → Kasse mit Rabattcode → Testkasse → bezahlt → Rechnung, Lieferschein, Inhaber-Mail → versendet", async () => {
    const seite = await api(url, "/katalog/top-sonne");
    assert.equal(seite.status, 200);
    const h = await seite.text();
    assert.match(h, /fertig in ca\. 14 Tagen/);
    assert.match(h, /<header class="katalog-kopf">.*Maschenwerk/s, "Kopf mit Logo und Menü");
    assert.match(h, /href="\/bestellung\/warenkorb"|action="\/bestellung\/warenkorb"/);
    assert.match(h, /href="\/bewertungen\/[0-9a-f-]{36}"/, "Verweis auf die Bewertungen");
    const optionen = [...h.matchAll(/<option value="([0-9a-f-]{36})\.([0-9a-f-]{36})">([^ <]+)/g)];
    assert.deepEqual(optionen.map((o) => o[3]), ["S", "M", "L"], "Variantenwahl im Formular");
    const [, produktId, variantenId] = optionen.find((o) => o[3] === "M");
    const positionen = [{ produktId, variantenId, menge: 1 }];

    const vor = await (await api(url, "/api/bestellung/vorschau", "POST", { positionen, versandart: "standard", rabattcode: "WILLKOMMEN" })).json();
    assert.equal(vor.warenwertCent, 6900);
    assert.equal(vor.rabattCent, 690, "10 % auf die Artikel");
    assert.equal(vor.gesamtCent, 6900 - 690 + 490);
    assert.deepEqual(vor.lieferlaender, ["DE"]);
    const kasse = { positionen, versandart: "standard", rabattcode: "WILLKOMMEN", name: "Anna Muster", email: "anna@example.at", lieferadresse: "Weg 1, 80331 München", land: "DE" };
    const c = await api(url, "/api/bestellung/checkout", "POST", kasse, { "idempotency-key": "s3-maschenwerk-schluessel-1" });
    const j = await c.json();
    assert.equal(c.status, 201, JSON.stringify(j));
    assert.equal((await api(url, `/api/zahlung/fake/${j.zahlungUrl.split("/").pop()}/bezahlen`, "POST")).status, 200);
    await warte(async () => (await sql(`SELECT status FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].status === "bezahlt");
    await warte(async () => (await sql(`SELECT count(*)::int AS n FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0].n === 1);
    const re = (await sql(`SELECT id, brutto_cent FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = '${j.id}'`))[0];
    assert.equal(re.brutto_cent, vor.gesamtCent, "Σ Rechnung = gesamt");
    const reZ = (await sql(`SELECT steuer_cent, netto_cent, steuerhinweis FROM rechnungen.rechnungen WHERE id = '${re.id}'`))[0];
    assert.deepEqual([reZ.steuer_cent, reZ.netto_cent, reZ.steuerhinweis], [0, vor.gesamtCent, HINWEIS], "keine Umsatzsteuer, Hinweis gespeichert");
    const pdf = await fetch(`${url}/api/rechnungen/${re.id}/pdf`, { headers: { cookie } });
    const pdfInhalt = pdfText(Buffer.from(await pdf.arrayBuffer()));
    assert.ok(pdfInhalt.includes(HINWEIS) && pdfInhalt.includes("Gesamtbetrag"), "PDF mit Hinweis");
    assert.ok(!pdfInhalt.replace("UStG", "").includes("USt") && !pdfInhalt.includes("Netto"), "PDF ohne USt-Zeilen");
    // Verwaltung der Rechnungen: Liste mit Filter nach Quelle, PDF und Lieferschein mit Schlusssatz und Hinweis
    const liste = await admApi("GET", `/api/rechnungen?quelle=bestellung&quelleId=${j.id}`);
    assert.deepEqual(liste.json.rechnungen.map((x) => x.id), [re.id]);
    const ls = await fetch(`${url}/api/rechnungen/${re.id}/lieferschein`, { headers: { cookie } });
    assert.equal(ls.status, 200);
    const lsText = pdfText(Buffer.from(await ls.arrayBuffer()));
    assert.ok(lsText.includes(schlusssatz), "Schlusssatz auf dem Lieferschein");
    assert.ok(lsText.includes(inhaberMail), "{email} im Hinweis ersetzt");
    assert.ok(!lsText.includes("{email}"));
    await k.mail.versand.versenden();
    const inhaber = trocken.gesendet.filter((m) => m.an === inhaberMail && /Neue Bestellung/.test(m.betreff));
    assert.equal(inhaber.length, 1, "genau eine Inhaber-Mail");
    assert.match(inhaber[0].text, new RegExp(`/admin/bestellung/${j.id}`));
    assert.ok(trocken.gesendet.some((m) => m.an === "anna@example.at" && /Rechnung/.test(m.betreff)), "Rechnung per Mail");
    const annaMails = trocken.gesendet.filter((m) => m.an === "anna@example.at");
    assert.ok(annaMails.length >= 3, "Bestell-, Zahlungs- und Rechnungsmail");
    for (const m of annaMails) assert.ok(m.text.includes(HINWEIS), `Hinweis in Mail ${m.betreff}`);
    assert.ok(!inhaber[0].text.includes("§ 19"), "Inhaber-Mail ohne Hinweis");
    assert.equal((await sql("SELECT genutzt::int AS n FROM (SELECT count(*) AS genutzt FROM bestellung.bestellungen WHERE rabattcode_id IS NOT NULL) x"))[0].n, 1);
    assert.equal((await admApi("POST", `/api/bestellung/${j.id}/versendet`, { sendungsnummer: "DE-1" })).status, 200);
    assert.equal((await sql(`SELECT status AS s FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].s, "versendet");
    // Storno in der Verwaltung: Gegenrechnung mit eigener Nummer, Rechnung unverändert
    const st = await admApi("POST", `/api/rechnungen/${re.id}/storno`, { grund: "Test: doppelt angelegt" });
    assert.equal(st.status, 201);
    assert.equal(st.json.bruttoCent, -vor.gesamtCent);
    assert.equal((await admApi("GET", `/api/rechnungen?quelle=bestellung&quelleId=${j.id}`)).json.rechnungen.length, 2);
    assert.equal((await sql(`SELECT brutto_cent FROM rechnungen.rechnungen WHERE id = '${re.id}'`))[0].brutto_cent, vor.gesamtCent);
    durchlauf.bestellung = j;
    durchlauf.token = new URL(j.link, "http://x").searchParams.get("token");
    durchlauf.produktId = produktId;
  });

  const durchlauf = {};

  test("Reklamation mit dem Bestell-Link → Erstattung über zahlung → Fall erstattet", async () => {
    const { bestellung: j, token } = durchlauf;
    const r = await api(url, "/api/reklamation", "POST", { token, grund: "beschaedigt", beschreibung: "Die Naht am Saum hat sich gelöst." });
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
    const fall = (await r.json()).id;
    assert.equal((await admApi("POST", `/api/reklamation/${fall}/erstatten`, { betragCent: 1000, notiz: "Teilerstattung" })).status, 202);
    await warte(async () => (await sql(`SELECT status FROM reklamation.faelle WHERE id = '${fall}'`))[0].status === "erstattet");
    await warte(async () => (await sql(`SELECT erstattet_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].erstattet_cent === 1000);
    assert.equal((await admApi("GET", "/api/reklamation")).json.faelle.length >= 1, true);
  });

  test("Bewertung mit dem Bestell-Link: offen bis zur Freigabe, danach im Block sichtbar", async () => {
    const { token, produktId } = durchlauf;
    const b = await api(url, "/api/bewertungen", "POST", { produktId, sterne: 5, text: "Sitzt wie angegossen.", anzeigename: "Anna", bestellToken: token });
    assert.equal(b.status, 201, JSON.stringify(await b.clone().json()));
    const erg = await b.json();
    assert.equal(erg.status, "offen", "Freigabe vor Anzeige");
    assert.equal((await (await api(url, `/api/bewertungen/${produktId}`)).json()).anzahl, 0);
    assert.equal((await admApi("POST", `/api/bewertungen/${erg.id}/freigeben`)).status, 200);
    const nach = await (await api(url, `/api/bewertungen/${produktId}`)).json();
    assert.equal(nach.anzahl, 1);
    assert.equal(nach.schnitt, 5);
    // ohne Kauf keine Bewertung
    const fremd = (await (await api(url, "/api/katalog/produkte/tasche-mond")).json()).id;
    assert.equal((await api(url, "/api/bewertungen", "POST", { produktId: fremd, sterne: 1, bestellToken: token })).status, 403);
  });

  test("Anfrage über /anfrage (Altcha-Löser) landet in /admin/kontakt; Newsletter-Anmeldung mit Bestätigungsmail", async () => {
    const loese = async () => loeseAufgabe(k.altcha.aufgabe(), { stueck: 2000 });
    const r = await api(url, "/api/kontakt", "POST", { name: "Bea", email: "bea@example.at", nachricht: "Ich möchte den Cardigan in Dunkelgrün." }, { "x-altcha": await loese() });
    assert.equal(r.status, 202);
    assert.equal((await api(url, "/api/kontakt", "POST", { name: "Bea", email: "bea@example.at", nachricht: "Hallo" })).status, 400, "ohne Altcha");
    assert.equal((await admApi("GET", "/api/kontakt/anfragen")).json.anfragen.length, 1);
    assert.equal((await api(url, "/api/newsletter/anmelden", "POST", { email: "carl@example.at" }, { "x-altcha": await loese() })).status, 202);
    await k.mail.versand.versenden();
    const m = trocken.gesendet.find((x) => x.an === "carl@example.at");
    assert.ok(m && /\/api\/newsletter\/bestaetigen\//.test(m.text), "Bestätigungsmail mit Link");
  });

  test("Verwaltung: alle Admin-Seiten der Module sind für die Inhaberin da (Navigation laut /api/kernel/ui)", async () => {
    const r = await fetch(`${url}/api/kernel/ui`, { headers: { cookie } });
    const ui = await r.json();
    const pfade = ui.navigation.map((n) => n.pfad);
    for (const p of ["/admin/bestellung", "/admin/bestellung/rabatte", "/admin/rechnungen", "/admin/reklamation", "/admin/bewertungen", "/admin/kontakt", "/admin/newsletter"]) assert.ok(pfade.includes(p), p);
    assert.ok(ui.module.some((m) => m.name === "katalog" && m.admin), "Produkte in der Verwaltung");
  });

  test("mit der echten tenant.json (Saos-Werte null): Kasse und Reklamation 409 nicht_eingerichtet, Seiten und Smoke grün", async () => {
    kRoh = await kernel.ladeKernel({ manifeste, tenant: { ...original, module: { ...original.module, konto: { hibp: false, cookieUnsicher: true } } }, env, db: t.db, queue: false, log: () => {} });
    hostRoh = kernel.erstelleHost({ router: kRoh.router, altcha: kRoh.altcha, log: () => {}, authentifiziere: kRoh.authentifiziere });
    urlRoh = `http://127.0.0.1:${(await hostRoh.starten(0)).port}`;
    assert.equal(original.module.katalog.steuersaetze, null);
    assert.equal(original.module.reklamation.fristTage, null);
    assert.deepEqual(original.module.bestellung.versandarten.map((v) => [v.id, v.preisCent]), [["normal", null], ["express", null]]);
    assert.equal(original.module.reklamation.fristAb, "versand");
    assert.equal((await api(urlRoh, "/api/inhalte/seiten/start")).status, 200);
    const { produktId } = durchlauf;
    for (const body of [{ positionen: [{ produktId, variantenId: null, menge: 1 }] }, { positionen: [{ produktId, variantenId: null, menge: 1 }], versandart: "normal" }]) {
      const r = await api(urlRoh, "/api/bestellung/vorschau", "POST", body);
      assert.equal(r.status, 409);
      assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
    }
    const neu = await fetch(`${urlRoh}/api/katalog/produkte`, { method: "POST", headers: { cookie, ...json }, body: JSON.stringify({ sku: "KU-TEST", titel: "Probe", kategorie: "probe", preisCent: 1000 }) });
    assert.equal(neu.status, 201, "Katalog schreiben geht ohne Steuersätze (Kleinunternehmer)");
    assert.equal((await neu.json()).steuersatz, 0);
    const rk = await api(urlRoh, "/api/reklamation", "POST", { token: durchlauf.token, grund: "beschaedigt", beschreibung: "Die Naht hat sich gelöst." });
    assert.equal(rk.status, 409);
    assert.equal((await rk.json()).fehler.details.grund, "nicht_eingerichtet");
    const bericht = await kRoh.smoke();
    assert.equal(bericht.ok, true, JSON.stringify(bericht));
  });
});
