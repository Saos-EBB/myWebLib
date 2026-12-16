// U-s2: Optionen, Merkmale und Pfand im Katalog (allgemein, kein Kundenbezug). Gegen KERNEL_TEST_PG.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import katalog, { merkmaleFehler, Optionen } from "./index";
import { produktHtml } from "./ssr";

const medien = defineModul({ name: "medien", version: "0.1.0", zweck: "Test-Anbieter.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "medien.hochgeladen": z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }), "medien.geloescht": z.object({ id: z.uuid(), besitzer: z.uuid() }) } } });
const bestellung = defineModul({ name: "bestellung", version: "0.1.0", zweck: "Test-Aufrufer des Ports katalog.preis.", braucht: ["katalog"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} });
const CONFIG = { waehrung: "EUR", steuersaetze: [0, 10, 20], bestandswarnungAb: null };

const FARBE = { schluessel: "farbe", label: "Farbe", werte: [{ wert: "rot", label: "Rot", farbe: "#aa0000" }, { wert: "blau", label: "Blau", farbe: "#0000aa" }] };
const GROESSE = { schluessel: "groesse", label: "Größe", werte: [{ wert: "s", label: "S" }, { wert: "m", label: "M" }] };

describe("Optionen: reine Prüfung", () => {
  test("Schema: Schlüssel, Werte 1–12, höchstens 5 Optionen, keine Doppelten, Farbe nur Hex", () => {
    assert.ok(Optionen.safeParse([FARBE, GROESSE]).success);
    assert.ok(!Optionen.safeParse([{ ...FARBE, schluessel: "Farbe" }]).success);
    assert.ok(!Optionen.safeParse([{ ...FARBE, werte: [] }]).success);
    assert.ok(!Optionen.safeParse([{ ...FARBE, werte: Array.from({ length: 13 }, (_, i) => ({ wert: `w${i}`, label: "x" })) }]).success);
    assert.ok(!Optionen.safeParse([FARBE, FARBE]).success, "Schlüssel doppelt");
    assert.ok(!Optionen.safeParse([{ ...FARBE, werte: [FARBE.werte[0], FARBE.werte[0]] }]).success, "Wert doppelt");
    assert.ok(!Optionen.safeParse([{ ...FARBE, werte: [{ wert: "x", label: "X", farbe: "red" }] }]).success, "Farbe nur Hex");
    assert.ok(!Optionen.safeParse(Array.from({ length: 6 }, (_, i) => ({ ...FARBE, schluessel: `o${i}` }))).success);
  });
  test("merkmaleFehler: jede Option genau einmal mit vorhandenem Wert", () => {
    const o = Optionen.parse([FARBE, GROESSE]);
    assert.equal(merkmaleFehler(o, { farbe: "rot", groesse: "s" }), null);
    assert.match(merkmaleFehler(o, { farbe: "rot" })!, /groesse.*fehlt/);
    assert.match(merkmaleFehler(o, { farbe: "gelb", groesse: "s" })!, /gelb/);
    assert.match(merkmaleFehler(o, { farbe: "rot", groesse: "s", x: "y" })!, /unbekannte Option/);
    assert.equal(merkmaleFehler([], {}), null);
    assert.match(merkmaleFehler([], { farbe: "rot" })!, /unbekannte Option/);
  });
  test("SSR: Pfand als eigene Zeile, ohne Pfand keine", () => {
    const basis = { id: "i", fertigungTage: null, slug: "a", titel: "A", kategorie: "k", beschreibung: "", steuersatz: 10, sku: "A", preisCent: 3600, preisMinCent: 3600, preisMaxCent: 3600, lieferbar: true, bild: null, bilder: [], varianten: [], pfandCent: 600 };
    const o = { sprache: "de", waehrung: "EUR", t: (k: string, w?: Record<string, string>) => (k === "pfand" ? `Pfand ${w!.preis}` : k) };
    assert.match(produktHtml(o as never, basis as never), /class="katalog-pfand">Pfand 6,00/);
    assert.doesNotMatch(produktHtml(o as never, { ...basis, pfandCent: null } as never), /katalog-pfand/);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_katalog_optionen_test";

describe("Optionen und Pfand gegen Postgres", { skip }, () => {
  let t: TestDb; let k: Kernel; let host: Host; let url = ""; let cookie = "";
  before(async () => {
    t = await testDb(DB, ["konto", "medien", "katalog", "bestellung"]);
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, medien: {}, katalog: CONFIG, bestellung: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    await send("POST", "/api/konto/registrieren", { email: "pia@example.at", passwort: "langes-passwort-1" });
    const r = await send("POST", "/api/konto/anmelden", { email: "pia@example.at", passwort: "langes-passwort-1" });
    const j = await r.json();
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('shop', '{katalog.bearbeiten}')", DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${j.nutzer.id}', 'shop')`, DB);
  });
  after(async () => { await host?.stoppen(); await k?.stoppen(); await t?.abraeumen(); });
  const send = (m: string, p: string, body?: unknown) => fetch(url + p, { method: m, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const produkt = async (extra: Record<string, unknown>) => { const r = await send("POST", "/api/katalog/produkte", { sku: "P", titel: "Produkt", kategorie: "k", preisCent: 1000, steuersatz: 10, ...extra }); assert.equal(r.status, 201, JSON.stringify(await r.clone().json())); return r.json(); };
  const variante = (id: string, merkmale: unknown, extra: Record<string, unknown> = {}) => send("POST", `/api/katalog/produkte/${id}/varianten`, { label: `V ${JSON.stringify(merkmale)}`, aufpreisCent: 0, merkmale, ...extra });
  const portPreis = (positionen: unknown[]): Promise<any> => (k.module.find((m) => m.manifest.name === "bestellung")!.kontext as any).ports.katalog.preis({ positionen });

  test("Variante mit fehlendem, unbekanntem oder falschem Merkmal → 400, doppelte Merkmale → 409", async () => {
    const p = await produkt({ sku: "O-1", optionen: [FARBE, GROESSE] });
    assert.equal((await variante(p.id, { farbe: "rot" })).status, 400, "Option fehlt");
    assert.equal((await variante(p.id, {})).status, 400, "gar keine");
    assert.equal((await variante(p.id, { farbe: "gelb", groesse: "s" })).status, 400, "Wert unbekannt");
    assert.equal((await variante(p.id, { farbe: "rot", groesse: "s", x: "y" })).status, 400, "Option unbekannt");
    assert.equal((await variante(p.id, { farbe: "rot", groesse: "s" }, { sku: "O-1-rot-s" })).status, 201);
    const doppelt = await send("POST", `/api/katalog/produkte/${p.id}/varianten`, { label: "anderes Label", aufpreisCent: 0, merkmale: { farbe: "rot", groesse: "s" } });
    assert.equal(doppelt.status, 409, "gleiche Merkmale");
    assert.equal((await variante(p.id, { farbe: "rot", groesse: "m" }, { aufpreisCent: 250 })).status, 201);
    const d = await (await fetch(`${url}/api/katalog/produkte/${p.slug}`)).json();
    assert.deepEqual(d.optionen, [FARBE, GROESSE]);
    assert.deepEqual(d.varianten.map((v: any) => v.merkmale), [{ farbe: "rot", groesse: "s" }, { farbe: "rot", groesse: "m" }]);
    assert.equal(d.varianten[1].preisCent, 1250);
  });

  test("Optionen ändern: passen die Varianten danach noch, geht es; sonst 409; Produkt ohne Optionen wie bisher", async () => {
    const p = await produkt({ sku: "O-2", optionen: [FARBE] });
    await variante(p.id, { farbe: "rot" });
    const w = { titel: "Produkt", kategorie: "k", preisCent: 1000, steuersatz: 10, bestand: null, aktiv: true };
    assert.equal((await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, optionen: [] })).status, 409, "Option entfernen, die Varianten nutzen");
    assert.equal((await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, optionen: [{ ...FARBE, werte: [FARBE.werte[1]] }] })).status, 409, "genutzten Wert entfernen");
    assert.equal((await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, optionen: [FARBE, GROESSE] })).status, 409, "neue Option, Variante hat sie nicht");
    const ok = await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, optionen: [{ ...FARBE, label: "Farbton", werte: [...FARBE.werte, { wert: "gruen", label: "Grün" }] }] });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).optionen[0].werte.length, 3);
    const ohne = await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, titel: "Neuer Titel" });
    assert.equal((await ohne.json()).optionen[0].label, "Farbton", "optionen weggelassen = unverändert");
    const flach = await produkt({ sku: "O-3" });
    assert.deepEqual(flach.optionen, []);
    assert.equal((await variante(flach.id, {})).status, 201, "flache Variante wie bisher");
    assert.equal((await variante(flach.id, { farbe: "rot" }, { label: "x" })).status, 400, "ohne Optionen keine Merkmale");
  });

  test("Pfand: Anlegen, Ersetzen (weglassen = unverändert, null = entfernen), 0 und krumm 400, öffentlich + SSR + Port", async () => {
    assert.equal((await send("POST", "/api/katalog/produkte", { sku: "PF-0", titel: "Produkt", kategorie: "k", preisCent: 1, steuersatz: 10, pfandCent: 0 })).status, 400);
    assert.equal((await send("POST", "/api/katalog/produkte", { sku: "PF-0", titel: "Produkt", kategorie: "k", preisCent: 1, steuersatz: 10, pfandCent: 1.5 })).status, 400);
    const p = await produkt({ sku: "PF-1", pfandCent: 600 });
    assert.equal(p.pfandCent, 600);
    assert.equal((await (await fetch(`${url}/api/katalog/produkte/${p.slug}`)).json()).pfandCent, 600);
    assert.match(await (await fetch(`${url}/katalog/${p.slug}`)).text(), /katalog-pfand">zzgl\. 6,00/);
    const a = await portPreis([{ produktId: p.id, variantenId: null }]);
    assert.equal(a.positionen[0].pfandCent, 600);
    const w = { titel: "Produkt", kategorie: "k", preisCent: 1000, steuersatz: 10, bestand: null, aktiv: true };
    assert.equal((await (await send("PUT", `/api/katalog/produkte/${p.id}`, w)).json()).pfandCent, 600, "weggelassen");
    assert.equal((await (await send("PUT", `/api/katalog/produkte/${p.id}`, { ...w, pfandCent: null })).json()).pfandCent, null, "null entfernt");
    assert.equal((await portPreis([{ produktId: p.id, variantenId: null }])).positionen[0].pfandCent, null);
    assert.doesNotMatch(await (await fetch(`${url}/katalog/${p.slug}`)).text(), /katalog-pfand/);
  });
});
