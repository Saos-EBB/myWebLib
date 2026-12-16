import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ladeKernel, type Kernel } from "../kernel";
import { erstelleHost, type Host } from "../http/host";
import { admin, testDb, TEST_PG, type TestDb } from "../testdb";
import { markdownZuHtml, rechtsseiteHtml } from "./rechtsseite";

const skip = !TEST_PG && "KERNEL_TEST_PG fehlt";

describe("Rechtsseite als HTML (k11/2)", () => {
  test("Markdown-Untermenge, alles escapt, nur sichere Links", () => {
    assert.equal(markdownZuHtml("# Titel\n\nZeile 1\nZeile 2\n\n- a\n- **b**"),
      "<h2>Titel</h2>\n<p>Zeile 1<br>Zeile 2</p>\n<ul><li>a</li><li><strong>b</strong></li></ul>");
    assert.equal(markdownZuHtml("<script>alert(1)</script> <img src=x onerror=y>"), "<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=y&gt;</p>");
    assert.equal(markdownZuHtml("[Mail](mailto:a@b.at) [Web](https://x.at/?a=1&b=2) [Pfad](/dsgvo/agb)"),
      '<p><a href="mailto:a@b.at">Mail</a> <a href="https://x.at/?a=1&amp;b=2">Web</a> <a href="/dsgvo/agb">Pfad</a></p>');
    for (const boese of ["[x](javascript:alert(1))", "[x](http://x.at)", "[x](//evil.at)", '[x](https://a.at"onmouseover="y)']) {
      assert.doesNotMatch(markdownZuHtml(boese), /<a /, boese);
    }
  });

  test("Seite: lang, hreflang, Umschalter, Stand, Titel escapt; Beschriftung en für unbekannte Sprache", () => {
    const h = rechtsseiteHtml({ art: "agb", version: "2.1", sprache: "en", titel: "Terms <b>", inhalt: "Text", gueltigAb: new Date("2026-12-07T10:00:00Z"), sprachen: ["de", "en"] });
    assert.match(h, /<html lang="en">/);
    assert.match(h, /<title>Terms &lt;b&gt;<\/title>/);
    assert.match(h, /<link rel="alternate" hreflang="de" href="\/dsgvo\/agb\?sprache=de">/);
    assert.match(h, /<a href="\/dsgvo\/agb\?sprache=de" hreflang="de" lang="de">Deutsch<\/a>/);
    assert.match(h, /<span aria-current="page" lang="en">English<\/span>/);
    assert.match(h, /Version 2.1, valid from <time datetime="2026-12-07">/);
    assert.doesNotMatch(h, /<script/);
    const fr = rechtsseiteHtml({ art: "agb", version: "1", sprache: "fr", titel: "CGV", inhalt: "x", gueltigAb: new Date(), sprachen: ["fr"] });
    assert.match(fr, /<html lang="fr">/);
    assert.doesNotMatch(fr, /<nav/, "eine Sprache: kein Umschalter");
  });
});

describe("Rechtstexte und AGB-Zustimmung gegen Postgres (k11)", { skip }, () => {
  const DB = "kernel_rechtstexte_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const chef = randomUUID();
  const nutzer = randomUUID();
  let wer: { id: string; rechte: Set<string> } | null = null;

  before(async () => {
    t = await testDb(DB, []);
    k = await ladeKernel({ manifeste: [], db: t.db, queue: false, log: () => {}, tenant: { module: {} } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => wer });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const req = (methode: string, pfad: string, body?: unknown) => fetch(url + pfad, {
    method: methode, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const alsChef = () => { wer = { id: chef, rechte: new Set(["dsgvo.rechtstexte"]) }; };
  const alsNutzer = () => { wer = { id: nutzer, rechte: new Set() }; };
  const veroeffentliche = async (b: Record<string, unknown>) => { alsChef(); return req("POST", "/api/dsgvo/rechtstexte", b); };

  test("Veröffentlichen nur mit dsgvo.rechtstexte; Fassung unveränderlich, Änderung = neue Version", async () => {
    alsNutzer();
    assert.equal((await req("POST", "/api/dsgvo/rechtstexte", { art: "agb", version: "1.0", sprache: "de", titel: "AGB", inhalt: "x" })).status, 403);
    const r = await veroeffentliche({ art: "agb", version: "1.0", sprache: "de", titel: "AGB", inhalt: "# AGB\n\nErste Fassung." });
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { art: "agb", version: "1.0", sprache: "de", zustimmung: true }, "AGB verlangen Zustimmung");
    assert.equal((await veroeffentliche({ art: "agb", version: "1.0", sprache: "de", titel: "AGB", inhalt: "geändert" })).status, 400);
    assert.equal((await veroeffentliche({ art: "agb", version: "1.0", sprache: "en", titel: "Terms", inhalt: "First.", zustimmung: false })).status, 400, "zustimmung je Version gleich");
    assert.equal((await veroeffentliche({ art: "agb", version: "1.0", sprache: "en", titel: "Terms", inhalt: "First version." })).status, 201);
    assert.equal((await veroeffentliche({ art: "agb", version: "0.9", sprache: "de", titel: "AGB", inhalt: "x", gueltigAb: "2020-01-01T00:00:00Z" })).status, 400, "nicht rückwirkend");
    assert.equal((await veroeffentliche({ art: "kekse", version: "1", sprache: "de", titel: "x", inhalt: "x" })).status, 400);
    assert.equal((await veroeffentliche({ art: "impressum", version: "1", sprache: "de", titel: "Impressum", inhalt: "Muster GmbH" })).status, 201);
    const ctx = k.module.find((m) => m.manifest.name === "dsgvo")!.kontext;
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("UPDATE rechtstexte SET inhalt = 'x'")), (e: any) => e.code === "42501");
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("DELETE FROM rechtstexte")), (e: any) => e.code === "42501");
    const audit = (await admin("SELECT akteur, aktion, ziel FROM kernel.audit WHERE aktion = 'rechtstext_veroeffentlicht' ORDER BY id", DB)).rows;
    assert.deepEqual(audit.map((a) => [a.akteur, a.ziel]), [[chef, "agb@1.0"], [chef, "agb@1.0"], [chef, "impressum@1"]]);
  });

  test("öffentlich lesen: gültige Fassung je Sprache, keine stille Rückfall-Sprache", async () => {
    wer = null;
    const de = await (await req("GET", "/api/dsgvo/rechtstexte/agb")).json();
    assert.deepEqual([de.version, de.sprache, de.titel, de.zustimmung], ["1.0", "de", "AGB", true]);
    assert.equal((await (await req("GET", "/api/dsgvo/rechtstexte/agb?sprache=en")).json()).titel, "Terms");
    const fr = await req("GET", "/api/dsgvo/rechtstexte/agb?sprache=fr");
    assert.equal(fr.status, 404);
    assert.deepEqual((await fr.json()).fehler.details, { sprachen: ["de", "en"] });
    assert.equal((await req("GET", "/api/dsgvo/rechtstexte/datenschutz")).status, 404);
    assert.equal((await req("GET", "/api/dsgvo/rechtstexte/kekse")).status, 404);
    assert.equal((await (await req("GET", "/api/dsgvo/rechtstexte/impressum")).json()).zustimmung, false);
  });

  test("Seiten /dsgvo/:art: HTML mit CSP, Sprache, Datenschutz mit Auszug aus dem Verarbeitungsverzeichnis", async () => {
    assert.equal((await veroeffentliche({ art: "datenschutz", version: "1", sprache: "de", titel: "Datenschutz", inhalt: "## Verantwortlich\n\nMuster GmbH" })).status, 201);
    assert.equal((await veroeffentliche({ art: "datenschutz", version: "1", sprache: "en", titel: "Privacy", inhalt: "## Controller\n\nMuster GmbH" })).status, 201);
    wer = null;
    const r = await fetch(`${url}/dsgvo/datenschutz`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type")!, /^text\/html; charset=utf-8/);
    assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
    assert.match(r.headers.get("content-security-policy")!, /font-src 'self'/, "Schriften des Themes kommen von der eigenen Adresse");
    assert.equal(r.headers.get("content-language"), "de");
    const h = await r.text();
    assert.match(h, /<html lang="de">/);
    assert.match(h, /<h3>Verantwortlich<\/h3>/, "## → h3, h1 ist der Titel");
    assert.match(h, /<h2 id="verarbeitungen">Verarbeitungen in dieser Anwendung<\/h2>/);
    assert.match(h, /<td>konto<\/td>/);
    assert.match(h, /<td>dsgvo<\/td><td>Nachweis von Einwilligungen \(Art. 7 Abs. 1\)<\/td>/);
    const en = await (await fetch(`${url}/dsgvo/datenschutz?sprache=en`)).text();
    assert.match(en, /<html lang="en">/);
    assert.match(en, /Processing in this application/);
    const agb = await (await fetch(`${url}/dsgvo/agb`)).text();
    assert.doesNotMatch(agb, /verarbeitungen/, "Auszug nur bei Datenschutz");
    assert.equal((await fetch(`${url}/dsgvo/agb?sprache=fr`)).status, 404);
    assert.equal((await fetch(`${url}/dsgvo/kekse`)).status, 404);
    assert.equal((await fetch(`${url}/dsgvo/agb?sprache=DE`)).status, 400);
    const css = await fetch(`${url}/dsgvo/rechtsseite.css`);
    assert.match(css.headers.get("content-type")!, /^text\/css/);
    assert.match(await css.text(), /\.legal \{ max-width/);
  });

  test("Zustimmung: offen, zustimmen, neue AGB-Version macht sie wieder offen; künftige Version erst ab gueltigAb", async () => {
    wer = null;
    assert.equal((await req("GET", "/api/dsgvo/zustimmung")).status, 401);
    alsNutzer();
    assert.deepEqual(await (await req("GET", "/api/dsgvo/zustimmung")).json(), { offen: [{ art: "agb", version: "1.0" }] });
    assert.equal((await req("POST", "/api/dsgvo/zustimmung", { art: "agb", version: "0.5" })).status, 400, "nur gültige Version");
    assert.equal((await req("POST", "/api/dsgvo/zustimmung", { art: "impressum", version: "1" })).status, 400, "Impressum braucht keine");
    assert.deepEqual(await (await req("POST", "/api/dsgvo/zustimmung", { art: "agb", version: "1.0" })).json(), { offen: [] });
    assert.deepEqual(await (await req("GET", "/api/dsgvo/zustimmung")).json(), { offen: [] });

    // angekündigt für morgen: noch nicht gültig, Zustimmung bleibt erledigt
    const morgen = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await veroeffentliche({ art: "agb", version: "2.0", sprache: "de", titel: "AGB", inhalt: "Zweite Fassung.", gueltigAb: morgen })).status, 201);
    alsNutzer();
    assert.deepEqual(await (await req("GET", "/api/dsgvo/zustimmung")).json(), { offen: [] });
    assert.equal((await (await req("GET", "/api/dsgvo/rechtstexte/agb")).json()).version, "1.0");
    const v = await (await req("GET", "/api/dsgvo/rechtstexte/agb/versionen")).json();
    assert.deepEqual(v.map((x: any) => [x.version, x.sprachen, x.kommend]), [["2.0", ["de"], true], ["1.0", ["de", "en"], false]]);

    // ab sofort gültige Version 2.1 → wieder offen
    assert.equal((await veroeffentliche({ art: "agb", version: "2.1", sprache: "de", titel: "AGB", inhalt: "Dritte Fassung." })).status, 201);
    alsNutzer();
    assert.deepEqual(await (await req("GET", "/api/dsgvo/zustimmung")).json(), { offen: [{ art: "agb", version: "2.1" }] });
    // Widerruf über die allgemeine Einwilligungs-Route zählt auch
    assert.equal((await req("POST", "/api/dsgvo/zustimmung", { art: "agb", version: "2.1" })).status, 200);
    assert.equal((await req("POST", "/api/dsgvo/einwilligungen", { zweck: "agb", version: "2.1", erteilt: false })).status, 201);
    assert.deepEqual(await (await req("GET", "/api/dsgvo/zustimmung")).json(), { offen: [{ art: "agb", version: "2.1" }] });
    const n = (await admin(`SELECT version, erteilt FROM dsgvo.einwilligungen WHERE nutzer_id = '${nutzer}' ORDER BY id`, DB)).rows;
    assert.deepEqual(n, [{ version: "1.0", erteilt: true }, { version: "2.1", erteilt: true }, { version: "2.1", erteilt: false }], "Nachweis bleibt vollständig");
  });
});
