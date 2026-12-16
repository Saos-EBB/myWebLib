// U-s2: Pfand, Lieferländer, Inhaber-Mail und Block-Prüfung der Bestellung (allgemein, kein Kundenbezug).
// pfandSteuersatz 20 und die Versandpreise sind hier Testwerte, kein Kundenwert.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import bestellung, { BestellungConfig } from "./index";
import { pfandSumme, pfandZeilen, rechnungsZeilen, summenMitPfand, verteile } from "./rechnen";

const DB = "bestellung_pfand_test";
const SECRET = "t".repeat(40);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VERSAND = [{ id: "post", name: "Post", preisCent: 590, steuersatz: 20 }];
const BASIS = { gastCheckout: true, versandarten: VERSAND, linkTage: 30, rate: { checkoutMax: 10_000, leseMax: 10_000 } };

describe("Pfand: Rechenregeln", () => {
  test("Gesamt = Warenwert − Rabatt + Pfand + Versand; 100 % Rabatt lässt Pfand und Versand stehen", () => {
    const pos = [{ preisCent: 3600, pfandCent: 600, menge: 2 }, { preisCent: 1000, pfandCent: 0, menge: 1 }];
    assert.deepEqual(summenMitPfand(pos, 0, 590), { warenwertCent: 8200, rabattCent: 0, versandCent: 590, gesamtCent: 8200 + 1200 + 590, pfandCent: 1200 });
    assert.equal(summenMitPfand(pos, 8200, 590).gesamtCent, 1200 + 590);
    assert.equal(pfandSumme([]), 0);
  });
  test("Eigenschaft: Σ Rechnungszeilen (Ware + Pfand + Versand) = Gesamt", () => {
    let z = 12345;
    const zufall = (max: number) => { z = (z * 1103515245 + 12345) % 2147483648; return z % (max + 1); };
    for (let lauf = 0; lauf < 300; lauf++) {
      const n = 1 + zufall(5);
      const pos = Array.from({ length: n }, (_, i) => ({ bezeichnung: `P${i}`, preisCent: 1 + zufall(9000), menge: 1 + zufall(9), pfandCent: zufall(1) ? 1 + zufall(800) : 0, steuersatz: 20 }));
      const warenwert = pos.reduce((a, p) => a + p.preisCent * p.menge, 0);
      const rabatt = zufall(warenwert);
      const versand = zufall(1500);
      const s = summenMitPfand(pos, rabatt, versand);
      const anteile = verteile(pos.map((p) => p.preisCent * p.menge), rabatt);
      const zeilen = [
        ...rechnungsZeilen(pos.map((p, i) => ({ bezeichnung: p.bezeichnung, menge: p.menge, einzelpreisCent: p.preisCent, rabattCent: anteile[i]!, steuersatz: p.steuersatz }))),
        ...pfandZeilen(pos, 0),
      ];
      assert.equal(zeilen.reduce((a, x) => a + x.menge * x.einzelBruttoCent, 0) + versand, s.gesamtCent, `Lauf ${lauf}`);
    }
  });
  test("pfandZeilen: nur Positionen mit Pfand, Bezeichnung „Pfand: …“", () => {
    assert.deepEqual(pfandZeilen([{ bezeichnung: "Tray", menge: 2, pfandCent: 600 }, { bezeichnung: "Heft", menge: 1, pfandCent: 0 }], 13),
      [{ bezeichnung: "Pfand: Tray", menge: 2, einzelBruttoCent: 600, steuersatz: 13 }]);
  });
});

describe("Config (U-s2)", () => {
  test("pfandSteuersatz, lieferlaender, inhaberMail: Grenzen; ohne Angabe bleibt die Ausgabe wie bisher", () => {
    assert.deepEqual(BestellungConfig.parse({ gastCheckout: true }).versandarten, null);
    assert.ok(!("pfandSteuersatz" in BestellungConfig.parse({ gastCheckout: true })));
    assert.ok(BestellungConfig.safeParse({ gastCheckout: true, pfandSteuersatz: 0, lieferlaender: ["AT", "DE"], inhaberMail: "a@example.at" }).success);
    assert.ok(BestellungConfig.safeParse({ gastCheckout: true, pfandSteuersatz: null, lieferlaender: null }).success);
    for (const falsch of [{ pfandSteuersatz: 101 }, { pfandSteuersatz: -1 }, { lieferlaender: [] }, { lieferlaender: ["at"] }, { lieferlaender: ["AT", "AT"] }, { lieferlaender: ["AUT"] }, { inhaberMail: "kein-mail" },
      { lieferlaender: Array.from({ length: 51 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))) }]) {
      assert.ok(!BestellungConfig.safeParse({ gastCheckout: true, ...falsch }).success, JSON.stringify(falsch));
    }
  });
});

// ---- Fakes (Strukturregel: kein Import zwischen Modulen)
const KATALOG = new Map<string, any>();
class NichtVerfuegbar extends Error { readonly code = "katalog.nicht_verfuegbar"; constructor(readonly index: number) { super("katalog.nicht_verfuegbar"); } }
const katalog = defineModul({
  name: "katalog", version: "0.1.0", zweck: "Test-Anbieter von katalog.preis.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "katalog.produkt_geaendert": z.any() }, hoert: { "bestellung.aufgegeben": async () => {} } },
  ports: { preis: {
    ein: z.object({ positionen: z.array(z.object({ produktId: z.uuid(), variantenId: z.uuid().nullable() }).strict()).min(1).max(100) }).strict(),
    aus: z.any(),
    fn: (ein: { positionen: { produktId: string; variantenId: string | null }[] }) => ({
      waehrung: "EUR",
      positionen: ein.positionen.map((p, i) => { const a = KATALOG.get(p.produktId); if (!a) throw new NichtVerfuegbar(i); return { produktId: p.produktId, variantenId: p.variantenId, ...a }; }),
    }),
  } },
});
const zahlung = defineModul({
  name: "zahlung", version: "0.1.0", zweck: "Test-Anbieter von zahlung.starten.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "zahlung.eingegangen": z.any(), "zahlung.erstattet": z.any() } },
  ports: { starten: {
    ein: z.object({ betragCent: z.number().int().positive(), waehrung: z.string(), referenz: z.string() }).strict(),
    aus: z.object({ id: z.uuid(), url: z.string() }).strict(),
    fn: (ein: { referenz: string }) => ({ id: U(7), url: `/zahlung/fake/${ein.referenz.slice(-8)}` }),
  } },
});
const bezahlt: any[] = [];
const hoerer = defineModul({ name: "hoerer", version: "0.1.0", zweck: "Hört auf bestellung.bezahlt.", braucht: ["bestellung"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { hoert: { "bestellung.bezahlt": async (d) => { bezahlt.push(d); } } } });

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
describe("Pfand, Länder, Inhaber-Mail gegen Postgres", { skip }, () => {
  let t: TestDb; let kA: Kernel; let kB: Kernel; let kC: Kernel; const hosts: Host[] = []; let urlA = ""; let urlB = ""; let urlC = "";
  const trocken = new Trockenlauf();
  const ctxVon = (k: Kernel) => k.module.find((m) => m.manifest.name === "bestellung")!.kontext as ModulKontext<any>;
  const P = (n: number) => U(100 + n);
  before(async () => {
    t = await testDb(DB, ["katalog", "zahlung", "bestellung", "hoerer"], { fakes: ["katalog", "zahlung"] });
    const env = { BESTELLUNG_LINK_SCHLUESSEL: SECRET };
    const lade = (config: unknown, queue: boolean) => ladeKernel({ manifeste: [katalog, zahlung, bestellung, hoerer], tenant: { module: { katalog: {}, zahlung: {}, bestellung: config, hoerer: {} } }, env, db: t.db, queue, mailTransport: trocken, log: (...a: unknown[]) => { if (process.env.DEBUG_T) console.error(JSON.stringify(a)); } });
    kA = await lade({ ...BASIS, pfandSteuersatz: 20, inhaberMail: "inhaber@example.at" }, true);
    kB = await lade(BASIS, false);
    kC = await lade({ ...BASIS, pfandSteuersatz: 20, lieferlaender: ["AT", "DE"] }, false);
    for (const [k, setze] of [[kA, (u: string) => { urlA = u; }], [kB, (u: string) => { urlB = u; }], [kC, (u: string) => { urlC = u; }]] as const) {
      const h = erstelleHost({ router: k.router, log: (...a: unknown[]) => { if (process.env.DEBUG_T) console.error(JSON.stringify(a)); }, authentifiziere: (async (req: any) => req.headers["x-test"] === "verwalter" ? { id: U(901), rechte: new Set(["bestellung.verwalten", "bestellung.rabatte"]) } : null) as never });
      hosts.push(h);
      setze(`http://127.0.0.1:${(await h.starten(0)).port}`);
    }
    KATALOG.set(P(1), { sku: "TRAY", titel: "Tray", variantenLabel: null, preisCent: 3600, steuersatz: 10, bestand: null, lieferbar: true, pfandCent: 600 });
    KATALOG.set(P(2), { sku: "TEIL", titel: "Teil", variantenLabel: null, preisCent: 1000, steuersatz: 20, bestand: null, lieferbar: true, pfandCent: null });
  });
  after(async () => { for (const h of hosts) await h.stoppen(); for (const k of [kA, kB, kC]) await k?.stoppen(); await t?.abraeumen(); });

  let n = 0;
  const api = (basis: string, pfad: string, methode = "GET", body?: unknown, wer?: string) => fetch(basis + pfad, {
    method: methode, headers: { ...(wer ? { "x-test": wer } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...(methode === "POST" ? { "idempotency-key": `pfand-${++n}-${Math.random().toString(36).slice(2, 8)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const kasse = (extra: Record<string, unknown> = {}) => ({ positionen: [{ produktId: P(1), variantenId: null, menge: 2 }, { produktId: P(2), variantenId: null, menge: 1 }], versandart: "post", name: "Anna", email: "anna@example.at", lieferadresse: "Hauptstraße 1, Wien", ...extra });
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const eingegangen = (k: Kernel, id: string, betragCent: number) => k.module.find((m) => m.manifest.name === "bestellung")!.manifest.events!.hoert!["zahlung.eingegangen"]!({ zahlungId: U(7), referenz: `bestellung:${id}`, betragCent, waehrung: "EUR" }, ctxVon(k));

  test("Vorschau und Checkout: Pfand als eigene Zeile, Gesamt = Warenwert − Rabatt + Pfand + Versand, Rabatt nie auf Pfand", async () => {
    await api(urlA, "/api/bestellung/rabatte", "POST", { code: "ALLES", prozent: 100 }, "verwalter");
    const v = await (await api(urlA, "/api/bestellung/vorschau", "POST", { positionen: kasse().positionen, versandart: "post" })).json();
    assert.equal(v.warenwertCent, 8200);
    assert.equal(v.pfandCent, 1200);
    assert.equal(v.gesamtCent, 8200 + 1200 + 590);
    assert.equal(v.positionen[0].pfandCent, 600);
    assert.equal("pfandCent" in v.positionen[1], false, "ohne Pfand kein Feld");
    const frei = await (await api(urlA, "/api/bestellung/vorschau", "POST", { positionen: kasse().positionen, versandart: "post", rabattcode: "ALLES" })).json();
    assert.equal(frei.gesamtCent, 1200 + 590, "100 % Rabatt lässt Pfand und Versand stehen");
    const r = await api(urlA, "/api/bestellung/checkout", "POST", kasse({ rabattcode: "ALLES" }));
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
    const j = await r.json();
    const b = (await sql(`SELECT * FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0];
    assert.deepEqual([b.warenwert_cent, b.rabatt_cent, b.pfand_cent, b.versand_cent, b.gesamt_cent, b.pfand_steuersatz], [8200, 8200, 1200, 590, 1790, "20.00"]);
    assert.deepEqual((await sql(`SELECT pfand_cent FROM bestellung.positionen WHERE bestellung_id = '${j.id}' ORDER BY position`)).map((x) => x.pfand_cent), [600, 0]);
    await assert.rejects(admin(`UPDATE bestellung.bestellungen SET gesamt_cent = gesamt_cent + 1 WHERE id = '${j.id}'`, DB), /check|violat/i, "CHECK mit Pfand");
    const ansicht = await (await api(urlA, "/api/bestellung/ansehen", "POST", { token: new URL(j.link, "http://x").searchParams.get("token") })).json();
    assert.equal(ansicht.pfandCent, 1200);
    assert.equal(ansicht.gesamtCent, 1790);
  });

  test("pfandSteuersatz null und Pfand im Warenkorb → 409 nicht_eingerichtet; ohne Pfand geht es", async () => {
    for (const [pfad, body] of [["/api/bestellung/vorschau", { positionen: kasse().positionen }], ["/api/bestellung/checkout", kasse()]] as const) {
      const r = await api(urlB, pfad, "POST", body);
      assert.equal(r.status, 409, pfad);
      assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
    }
    assert.equal((await api(urlB, "/api/bestellung/checkout", "POST", kasse({ positionen: [{ produktId: P(2), variantenId: null, menge: 1 }] }))).status, 201);
  });

  test("bestellung.bezahlt mit Pfand-Zeilen, Σ Rechnung = gesamt_cent; genau eine Inhaber-Mail, auch bei doppeltem zahlung.eingegangen", async () => {
    const j = await (await api(urlA, "/api/bestellung/checkout", "POST", kasse({ land: undefined }))).json();
    const gesamt = (await sql(`SELECT gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].gesamt_cent;
    await eingegangen(kA, j.id, gesamt);
    await eingegangen(kA, j.id, gesamt);
    await kA.queue!.verteilen();
    for (let i = 0; i < 100 && !bezahlt.some((x) => x.bestellungId === j.id); i++) await new Promise((r) => setTimeout(r, 100));
    const e = bezahlt.filter((x) => x.bestellungId === j.id);
    assert.equal(e.length, 1);
    const zeilen = e[0].positionen as { bezeichnung: string; menge: number; einzelBruttoCent: number; steuersatz: number }[];
    assert.deepEqual(zeilen.filter((x) => x.bezeichnung.startsWith("Pfand")), [{ bezeichnung: "Pfand: Tray", menge: 2, einzelBruttoCent: 600, steuersatz: 20 }]);
    assert.equal(zeilen.reduce((a, x) => a + x.menge * x.einzelBruttoCent, 0), gesamt);
    await kA.mail.versand!.versenden();
    const inhaber = trocken.gesendet.filter((m) => m.an === "inhaber@example.at");
    assert.equal(inhaber.length, 1, "genau eine Mail");
    assert.match(inhaber[0]!.text, new RegExp(`/admin/bestellung/${j.id}`));
    assert.doesNotMatch(inhaber[0]!.text, /anna@example\.at|Hauptstraße/, "keine Kundendaten außer Name");
    assert.equal((await sql("SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE schluessel = 'inhaber-" + j.id + "'"))[0].n, 1);
  });

  test("ohne inhaberMail keine Inhaber-Mail", async () => {
    const j = await (await api(urlC, "/api/bestellung/checkout", "POST", kasse({ land: "AT" }))).json();
    const gesamt = (await sql(`SELECT gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].gesamt_cent;
    await eingegangen(kC, j.id, gesamt);
    assert.equal((await sql(`SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE schluessel LIKE 'inhaber-%' AND schluessel LIKE '%${j.id}'`))[0].n, 0);
  });

  test("Lieferländer: null = kein land (angegebenes 400); gesetzt = Pflicht, fremdes 400, erlaubtes gespeichert und in der Rechnungsadresse", async () => {
    assert.equal((await api(urlA, "/api/bestellung/checkout", "POST", kasse({ land: "AT" }))).status, 400, "ohne Liste kein land");
    assert.equal((await api(urlC, "/api/bestellung/checkout", "POST", kasse())).status, 400, "land fehlt");
    assert.equal((await api(urlC, "/api/bestellung/checkout", "POST", kasse({ land: "CH" }))).status, 400, "nicht in der Liste");
    assert.equal((await api(urlC, "/api/bestellung/checkout", "POST", kasse({ land: "at" }))).status, 400, "Kleinbuchstaben");
    const r = await api(urlC, "/api/bestellung/checkout", "POST", kasse({ land: "DE" }));
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal((await sql(`SELECT land FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].land, "DE");
    const gesamt = (await sql(`SELECT gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].gesamt_cent;
    await eingegangen(kC, j.id, gesamt);
    await kA.queue!.verteilen();
    for (let i = 0; i < 100 && !bezahlt.some((x) => x.bestellungId === j.id); i++) await new Promise((r2) => setTimeout(r2, 100));
    const ev = bezahlt.find((x) => x.bestellungId === j.id);
    assert.match(ev.empfaenger.adresse, /Hauptstraße 1, Wien.*DE/);
    const admin2 = await (await api(urlC, `/api/bestellung/admin/${j.id}`, "GET", undefined, "verwalter")).json();
    assert.equal(admin2.land, "DE");
  });

  test("Port bloecke_pruefen: kaufen und zubehoer", async () => {
    const ctx = ctxVon(kA) as any;
    const p = (bloecke: unknown) => ((kA.module.find((m) => m.manifest.name === "hoerer")!.kontext as any).ports.bestellung.bloecke_pruefen({ bloecke }));
    void ctx;
    assert.deepEqual(await p([{ typ: "bestellung.kaufen", daten: { produkt: "tray", knopf: "In den Warenkorb", sprung: { label: "Sorten", schritt: 2 }, werte: { "sorte.zirbe": { text: "Harzig", tokens: { bg: "#e6eedb" } } } } }, { typ: "bestellung.zubehoer", daten: { produkte: ["a", "b"] } }]), { ok: true });
    const f = await p([
      { typ: "bestellung.kaufen", daten: { produkt: "Tray!" } },
      { typ: "bestellung.kaufen", daten: { produkt: "tray", extra: 1 } },
      { typ: "bestellung.kaufen", daten: { produkt: "tray", werte: { "sorte.zirbe": { tokens: { bg: "url(x)" } } } } },
      { typ: "bestellung.kaufen", daten: { produkt: "tray", werte: { "sorte.zirbe": { tokens: { akzent: "#fff" } } } } },
      { typ: "bestellung.zubehoer", daten: { produkte: [] } },
      { typ: "bestellung.unbekannt", daten: {} },
    ]);
    assert.equal(f.ok, false);
    assert.deepEqual(f.fehler.map((x: any) => x.pfad.split(".").slice(0, 3).join(".")).sort(), ["0.daten.produkt", "1.daten", "2.daten.werte", "3.daten.werte", "4.daten.produkte", "5.typ"].sort());
  });
});
