// U-s3: Fertigungszeit und Darstellung der Produktseiten (Config `produktseite`) im Katalog. Allgemein, kein Kundenbezug.
// Reine Teile ohne DB, der Rest gegen KERNEL_TEST_PG.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import katalog, { Produktseite } from "./index";
import { listeHtml, produktHtml } from "./ssr";

const medien = defineModul({ name: "medien", version: "0.1.0", zweck: "Test-Anbieter.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "medien.hochgeladen": z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }), "medien.geloescht": z.object({ id: z.uuid(), besitzer: z.uuid() }) } } });
const bestellung = defineModul({ name: "bestellung", version: "0.1.0", zweck: "Test-Aufrufer.", braucht: ["katalog"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} });

const t = (k: string, w?: Record<string, string | number>) => ({ fertigung: `fertig in ca. ${w?.tage} Tagen`, kaufen: "In den Warenkorb", variante: "Variante", menue: "Menü", impressum: "Impressum", datenschutz: "Datenschutz", steuer: "inkl", zurueck: "zurück", varianten: "Varianten" } as Record<string, string>)[k] ?? k;
const V = (id: string, label: string, lieferbar = true) => ({ id, label, preisCent: 1000, lieferbar });
const PROD = { id: "p-1", fertigungTage: null as number | null, slug: "a-b", titel: "A <b>", kategorie: "k", beschreibung: "", steuersatz: 0, sku: "A", preisCent: 1000, preisMinCent: 1000, preisMaxCent: 1000, lieferbar: true, bild: null, bilder: [], pfandCent: null, varianten: [] as ReturnType<typeof V>[] };

describe("Produktseite: Config und Darstellung ohne DB", () => {
  test("Config: strict, Pfade mit Schrägstrich, nur {id}/{slug} als Platzhalter, keine Platzhalter im Warenkorbpfad", () => {
    assert.ok(Produktseite.safeParse({ warenkorbPfad: "/bestellung/warenkorb", verweise: [{ text: "Bewertungen", pfad: "/bewertungen/{id}" }], rahmen: { name: "X" } }).success);
    for (const falsch of [{ warenkorbPfad: "bestellung" }, { warenkorbPfad: "/a/{id}" }, { verweise: [{ text: "x", pfad: "/a/{kunde}" }] }, { x: 1 }, { rahmen: { name: "X", logo: "http://fremd/x.png" } }, { rahmen: { name: "" } }]) {
      assert.ok(!Produktseite.safeParse(falsch).success, JSON.stringify(falsch));
    }
  });
  test("Config-Tippfehler: Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [medien, katalog], tenant: { module: { medien: {}, katalog: { produktseite: { warenkorb: "/x" } } } }, log: () => {} }));
    const k = await ladeKernel({ manifeste: [medien, katalog], tenant: { module: { medien: {}, katalog: { produktseite: { warenkorbPfad: "/bestellung/warenkorb" } } } }, log: () => {} });
    await k.stoppen();
  });
  test("ohne Config: wie bisher, kein Formular, kein Kopf, keine Fertigungszeile", () => {
    const h = produktHtml({ sprache: "de", waehrung: "EUR", t }, { ...PROD, varianten: [V("v1", "Rot")] });
    assert.doesNotMatch(h, /<form|<header|<footer|katalog-fertigung/);
    assert.match(h, /<main class="katalog">/);
  });
  test("Formular: nur lieferbare Varianten, Wert id.variante; ohne Varianten verstecktes Feld; nicht lieferbar kein Formular", () => {
    const o = { sprache: "de", waehrung: "EUR", t, seite: { warenkorbPfad: "/bestellung/warenkorb" } };
    const h = produktHtml(o, { ...PROD, varianten: [V("v1", "Rot"), V("v2", "Blau", false)] });
    assert.match(h, /<form class="katalog-kaufen" method="get" action="\/bestellung\/warenkorb">/);
    assert.match(h, /<option value="p-1\.v1">Rot/);
    assert.doesNotMatch(h, /v2/);
    assert.match(produktHtml(o, PROD), /<input type="hidden" name="hinzu" value="p-1">/);
    assert.doesNotMatch(produktHtml(o, { ...PROD, lieferbar: false }), /<form/);
    assert.doesNotMatch(produktHtml(o, { ...PROD, varianten: [V("v2", "Blau", false)] }), /<form/);
  });
  test("Verweise ersetzen {id} und {slug}; Rahmen escapt Name und Fußzeile; Fertigungszeit steht da", () => {
    const o = { sprache: "de", waehrung: "EUR", t, seite: {
      verweise: [{ text: "Bewertungen <1>", pfad: "/bewertungen/{id}?s={slug}" }],
      rahmen: { name: "Laden <script>", logo: "/logo.svg", navigation: [{ label: "Shop", pfad: "/katalog" }], fusszeile: "Fuß & Co", fusslinks: [{ label: "AGB <x>", pfad: "/dsgvo/agb" }] },
    } };
    const h = produktHtml(o, { ...PROD, fertigungTage: 14 });
    assert.match(h, /href="\/bewertungen\/p-1\?s=a-b">Bewertungen &lt;1&gt;</);
    assert.match(h, /<header class="katalog-kopf"><a class="katalog-marke" href="\/"><img src="\/logo.svg" alt=""><span>Laden &lt;script&gt;<\/span>/);
    assert.match(h, /<li><a href="\/katalog">Shop<\/a><\/li>/);
    assert.match(h, /Fuß &amp; Co/);
    assert.match(h, /<a href="\/dsgvo\/agb">AGB &lt;x&gt;<\/a>/, "weitere Fußlinks");
    assert.match(h, /fertig in ca\. 14 Tagen/);
    assert.doesNotMatch(h, /<script>/);
    assert.match(listeHtml(o, { produkte: [], weiter: null, kategorie: null }), /<header class="katalog-kopf">/);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_katalog_seite_test";
const CONFIG = { waehrung: "EUR", steuersaetze: [0, 20], bestandswarnungAb: null, produktseite: { warenkorbPfad: "/bestellung/warenkorb", verweise: [{ text: "Bewertungen", pfad: "/bewertungen/{id}" }], rahmen: { name: "Testladen", navigation: [{ label: "Shop", pfad: "/katalog" }] } } };

describe("Fertigungszeit und Produktseite gegen Postgres", { skip }, () => {
  let db: TestDb; let k: Kernel; let host: Host; let url = ""; let cookie = "";
  before(async () => {
    db = await testDb(DB, ["konto", "medien", "katalog", "bestellung"]);
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: db.db, tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, medien: {}, katalog: CONFIG, bestellung: {} } } });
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
  const neu = (extra: Record<string, unknown> = {}) => ({ sku: "F-1", titel: "Stück", kategorie: "k", preisCent: 5000, steuersatz: 20, ...extra });

  test("fertigungTage: anlegen, ändern, entfernen; mit Bestand 400; Grenzen", async () => {
    const r = await senden("POST", "/api/katalog/produkte", neu({ fertigungTage: 10 }));
    assert.equal(r.status, 201);
    const p = await r.json();
    assert.equal(p.fertigungTage, 10);
    const ers = { titel: "Stück", kategorie: "k", preisCent: 5000, steuersatz: 20, bestand: null, aktiv: true };
    assert.equal((await (await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...ers, fertigungTage: 21 })).json()).fertigungTage, 21);
    assert.equal((await (await senden("PUT", `/api/katalog/produkte/${p.id}`, ers)).json()).fertigungTage, 21, "fehlt = unverändert");
    assert.equal((await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...ers, bestand: 3 })).status, 400, "Bestand zu gesetzter Fertigungszeit");
    assert.equal((await (await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...ers, bestand: 3, fertigungTage: null })).json()).fertigungTage, null, "null entfernt");
    assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "F-2", bestand: 2, fertigungTage: 5 }))).status, 400);
    for (const falsch of [0, 366, 1.5, "7"]) assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "F-3", fertigungTage: falsch }))).status, 400, String(falsch));
    assert.equal((await (await fetch(`${url}/api/katalog/produkte/${p.slug}`)).json()).fertigungTage, null, "öffentlich lesbar");
  });

  test("SSR: Fertigungszeit, Formular mit nur lieferbaren Varianten, Verweis, Rahmen, CSP erlaubt das Formular", async () => {
    const p = await (await senden("POST", "/api/katalog/produkte", neu({ sku: "F-9", titel: "Wunsch", fertigungTage: 14 }))).json();
    for (const [label, bestand] of [["Rot", null], ["Blau", 0]] as const) assert.equal((await senden("POST", `/api/katalog/produkte/${p.id}/varianten`, { label, aufpreisCent: 0, bestand })).status, 201);
    const r = await fetch(`${url}/katalog/${p.slug}`);
    const h = await r.text();
    assert.match(h, /fertig in ca\. 14 Tagen/);
    assert.match(h, /<form class="katalog-kaufen" method="get" action="\/bestellung\/warenkorb">/);
    assert.match(h, /<option value="[0-9a-f-]{36}\.[0-9a-f-]{36}">Rot/);
    assert.doesNotMatch(h, /<option[^>]*>Blau/, "nicht lieferbare Variante nicht wählbar");
    assert.match(h, new RegExp(`href="/bewertungen/${p.id}"`));
    assert.match(h, /<header class="katalog-kopf">.*Testladen/);
    assert.match(r.headers.get("content-security-policy")!, /form-action 'self'/);
    // Produkt ohne lieferbare Variante und die Liste: kein Formular, CSP ohne Formular
    const liste = await fetch(`${url}/katalog`);
    assert.match(liste.headers.get("content-security-policy")!, /form-action 'none'/);
    assert.match(await liste.text(), /Testladen/);
  });
});
