// U-s3b: Kleinunternehmer-Option im Katalog (`kleinunternehmerHinweis`): Verkauf ohne Steuersätze, Satz immer 0. Allgemein, kein Kundenbezug.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import katalog, { pruefeCsv } from "./index";
import { produktHtml } from "./ssr";

const HINWEIS = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
const medien = defineModul({ name: "medien", version: "0.1.0", zweck: "Test-Anbieter.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "medien.hochgeladen": z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }), "medien.geloescht": z.object({ id: z.uuid(), besitzer: z.uuid() }) } } });
const bestellung = defineModul({ name: "bestellung", version: "0.1.0", zweck: "Test-Aufrufer.", braucht: ["katalog"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} });
const t = (k: string, w?: Record<string, string | number>) => ({ steuer: `inkl. ${w?.satz} % USt.`, zurueck: "zurück", menue: "Menü", impressum: "Impressum", datenschutz: "Datenschutz" } as Record<string, string>)[k] ?? k;
const PROD = { id: "p-1", fertigungTage: null, slug: "a", titel: "A", kategorie: "k", beschreibung: "", steuersatz: 0, sku: "A", preisCent: 1000, preisMinCent: 1000, preisMaxCent: 1000, lieferbar: true, bild: null, bilder: [], pfandCent: null, varianten: [] };

describe("katalog Kleinunternehmer ohne DB", () => {
  test("Config: Option mit Steuersätzen ≠ [0] ist ein Startfehler, mit null oder [0] gültig, Text höchstens 300 Zeichen", async () => {
    const lade = (katalogConfig: unknown) => ladeKernel({ manifeste: [medien, katalog], tenant: { module: { medien: {}, katalog: katalogConfig } }, log: () => {} });
    await assert.rejects(lade({ waehrung: "EUR", steuersaetze: [19], kleinunternehmerHinweis: HINWEIS }), /Kleinunternehmer/);
    await assert.rejects(lade({ waehrung: "EUR", steuersaetze: [0, 19], kleinunternehmerHinweis: HINWEIS }), /Kleinunternehmer/);
    await assert.rejects(lade({ waehrung: "EUR", kleinunternehmerHinweis: "x".repeat(301) }));
    for (const ok of [{ waehrung: "EUR", kleinunternehmerHinweis: HINWEIS }, { waehrung: "EUR", steuersaetze: [0], kleinunternehmerHinweis: HINWEIS }, { waehrung: "EUR", steuersaetze: [19] }]) {
      const k = await lade(ok);
      await k.stoppen();
    }
  });

  test("CSV: mit steuersatzPflicht false ist die Spalte optional, vorhanden nur leer oder 0; ohne Option Pflicht wie bisher", () => {
    const text = "sku;titel;kategorie;preis\nA1;Mütze;m;39,90";
    const mit = pruefeCsv(text, [0], { steuersatzPflicht: false });
    assert.deepEqual(mit.fehler, []);
    assert.equal(mit.zeilen[0]!.w.steuersatz, 0);
    assert.match(pruefeCsv(text, [0, 19]).fehler[0]!.meldung, /Spalten fehlen: steuersatz/);
    const leer = pruefeCsv("sku;titel;kategorie;preis;steuersatz\nA1;Mütze;m;39,90;\nA2;Schal;m;10;0", [0], { steuersatzPflicht: false });
    assert.deepEqual(leer.fehler, []);
    assert.deepEqual(leer.zeilen.map((z) => z.w.steuersatz), [0, 0]);
    const neunzehn = pruefeCsv("sku;titel;kategorie;preis;steuersatz\nA1;Mütze;m;39,90;19", [0], { steuersatzPflicht: false });
    assert.equal(neunzehn.fehler[0]!.zeile, 2);
  });

  test("SSR: mit Hinweis steht der Text statt inkl. USt., ohne unverändert", () => {
    const mit = produktHtml({ sprache: "de", waehrung: "EUR", t, kleinunternehmerHinweis: HINWEIS }, PROD);
    assert.match(mit, /Gemäß § 19 UStG wird keine Umsatzsteuer berechnet\./);
    assert.doesNotMatch(mit, /% USt\./);
    const ohne = produktHtml({ sprache: "de", waehrung: "EUR", t }, { ...PROD, steuersatz: 20 });
    assert.match(ohne, /inkl\. 20 % USt\./);
    assert.doesNotMatch(ohne, /§ 19/);
    assert.match(produktHtml({ sprache: "de", waehrung: "EUR", t, kleinunternehmerHinweis: "a <b> & c" }, PROD), /a &lt;b&gt; &amp; c/);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_katalog_ku_test";

describe("katalog Kleinunternehmer gegen Postgres", { skip }, () => {
  let db: TestDb; let k: Kernel; let host: Host; let url = ""; let cookie = "";
  before(async () => {
    db = await testDb(DB, ["konto", "medien", "katalog", "bestellung"]);
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: db.db, tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, medien: {}, katalog: { waehrung: "EUR", kleinunternehmerHinweis: HINWEIS }, bestellung: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const j = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: j, body: JSON.stringify({ email: "p@example.at", passwort: "langes-passwort-1" }) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: j, body: JSON.stringify({ email: "p@example.at", passwort: "langes-passwort-1" }) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    const id = (await r.json()).nutzer.id;
    await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('shop', '{katalog.bearbeiten}')", DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${id}', 'shop')`, DB);
  });
  after(async () => { await host?.stoppen(); await k?.stoppen(); await db?.abraeumen(); });
  const senden = (methode: string, pfad: string, body?: unknown) => fetch(url + pfad, { method: methode, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const csv = (text: string, modus: string) => fetch(`${url}/api/katalog/import?modus=${modus}`, { method: "POST", headers: { "content-type": "text/csv", cookie }, body: text });
  const neu = (extra: Record<string, unknown> = {}) => ({ sku: "K-1", titel: "Mütze", kategorie: "m", preisCent: 3990, ...extra });

  test("POST ohne steuersatz → 201 mit Satz 0; Satz 19 → 400; Satz 0 ausdrücklich geht; PUT ohne Satz geht", async () => {
    const r = await senden("POST", "/api/katalog/produkte", neu());
    assert.equal(r.status, 201);
    const p = await r.json();
    assert.equal(p.steuersatz, 0);
    assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "K-2", steuersatz: 19 }))).status, 400);
    assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "K-3", steuersatz: 0 }))).status, 201);
    const ers = await senden("PUT", `/api/katalog/produkte/${p.id}`, { titel: "Mütze 2", kategorie: "m", preisCent: 4000, bestand: null, aktiv: true });
    assert.equal(ers.status, 200);
    assert.equal((await ers.json()).steuersatz, 0);
    assert.equal((await senden("PUT", `/api/katalog/produkte/${p.id}`, { titel: "Mütze 2", kategorie: "m", preisCent: 4000, steuersatz: 19, bestand: null, aktiv: true })).status, 400);
  });

  test("CSV ohne Spalte steuersatz wird übernommen (Satz 0), Satz 19 in der Spalte → 400 mit Zeile", async () => {
    assert.equal((await csv("sku;titel;kategorie;preis\nC-1;Schal;m;19,90", "pruefen")).status, 200);
    const r = await csv("sku;titel;kategorie;preis\nC-1;Schal;m;19,90\nC-2;Stulpen;m;12", "uebernehmen");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { neu: 2, aktualisiert: 0, geschrieben: true });
    const z = await admin("SELECT steuersatz::float8 AS s FROM katalog.produkte WHERE sku IN ('C-1','C-2')", DB);
    assert.deepEqual(z.rows.map((x) => x.s), [0, 0]);
    const falsch = await csv("sku;titel;kategorie;preis;steuersatz\nC-3;Socken;m;5;19", "pruefen");
    assert.equal(falsch.status, 400);
  });

  test("Port preis: Satz 0 auch für ein Altprodukt mit gespeichertem Satz 19; öffentliche Antwort ebenso", async () => {
    const p = await (await senden("POST", "/api/katalog/produkte", neu({ sku: "ALT-1" }))).json();
    await admin(`UPDATE katalog.produkte SET steuersatz = 19 WHERE id = '${p.id}'`, DB);
    const ctx = k.module.find((m) => m.manifest.name === "bestellung")!.kontext as unknown as { ports: { katalog: { preis(e: unknown): Promise<{ positionen: { steuersatz: number }[] }> } } };
    const r = await ctx.ports.katalog.preis({ positionen: [{ produktId: p.id, variantenId: null }] });
    assert.equal(r.positionen[0]!.steuersatz, 0);
    assert.equal((await (await fetch(`${url}/api/katalog/produkte/${p.slug}`)).json()).steuersatz, 0);
  });

  test("SSR-Seite mit Hinweistext, ohne „% USt.“", async () => {
    const p = await (await senden("POST", "/api/katalog/produkte", neu({ sku: "S-1" }))).json();
    const h = await (await fetch(`${url}/katalog/${p.slug}`)).text();
    assert.match(h, /Gemäß § 19 UStG wird keine Umsatzsteuer berechnet\./);
    assert.doesNotMatch(h, /% USt\./);
  });
});

describe("katalog ohne Option gegen Postgres (unverändert)", { skip }, () => {
  const DB2 = "modul_katalog_ku_aus_test";
  let db: TestDb; let k: Kernel; let host: Host; let url = ""; let cookie = "";
  before(async () => {
    db = await testDb(DB2, ["konto", "medien", "katalog", "bestellung"]);
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: db.db, tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, medien: {}, katalog: { waehrung: "EUR", steuersaetze: [0, 19] }, bestellung: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const j = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: j, body: JSON.stringify({ email: "q@example.at", passwort: "langes-passwort-1" }) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: j, body: JSON.stringify({ email: "q@example.at", passwort: "langes-passwort-1" }) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    const id = (await r.json()).nutzer.id;
    await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('shop', '{katalog.bearbeiten}')", DB2);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${id}', 'shop')`, DB2);
  });
  after(async () => { await host?.stoppen(); await k?.stoppen(); await db?.abraeumen(); });
  const senden = (pfad: string, body: unknown) => fetch(url + pfad, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });

  test("POST ohne steuersatz → 400, CSV ohne Spalte → 400, mit Satz 19 → 201 und SSR „inkl. 19 % USt.“", async () => {
    assert.equal((await senden("/api/katalog/produkte", { sku: "X-1", titel: "Mütze", kategorie: "m", preisCent: 3990 })).status, 400);
    const c = await fetch(`${url}/api/katalog/import?modus=pruefen`, { method: "POST", headers: { "content-type": "text/csv", cookie }, body: "sku;titel;kategorie;preis\nA;B;c;1" });
    assert.equal(c.status, 400);
    const r = await senden("/api/katalog/produkte", { sku: "X-2", titel: "Mütze", kategorie: "m", preisCent: 3990, steuersatz: 19 });
    assert.equal(r.status, 201);
    const h = await (await fetch(`${url}/katalog/${(await r.json()).slug}`)).text();
    assert.doesNotMatch(h, /§ 19/);
  });
});
