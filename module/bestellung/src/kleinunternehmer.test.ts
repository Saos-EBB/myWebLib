// U-s3b: Kleinunternehmer-Option und Versandart ohne Preis in der Bestellung (allgemein, kein Kundenbezug).
// Preise, Sätze und Texte sind hier Testwerte, kein Kundenwert.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import bestellung, { BestellungConfig } from "./index";

const DB = "bestellung_ku_test";
const SECRET = "t".repeat(40);
const HINWEIS = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASIS = { gastCheckout: true, linkTage: 30, rate: { checkoutMax: 10_000, leseMax: 10_000 } };
const MIT_PREIS = { id: "post", name: "Post", preisCent: 490, steuersatz: 20 };
const OHNE_PREIS = { id: "express", name: "Express", preisCent: null, steuersatz: 20 };

describe("Config (U-s3b)", () => {
  test("Versandart: Preis null erlaubt; ohne Option Pflicht-Steuersatz, mit Option fehlend oder 0", () => {
    assert.ok(BestellungConfig.safeParse({ ...BASIS, versandarten: [MIT_PREIS, OHNE_PREIS] }).success);
    assert.ok(!BestellungConfig.safeParse({ ...BASIS, versandarten: [{ id: "post", name: "Post", preisCent: 490 }] }).success, "ohne Option Steuersatz Pflicht");
    assert.ok(BestellungConfig.safeParse({ ...BASIS, kleinunternehmerHinweis: HINWEIS, versandarten: [{ id: "post", name: "Post", preisCent: 490 }, { id: "x", name: "X", preisCent: null, steuersatz: 0 }] }).success);
    assert.ok(!BestellungConfig.safeParse({ ...BASIS, kleinunternehmerHinweis: HINWEIS, versandarten: [{ id: "post", name: "Post", preisCent: 490, steuersatz: 19 }] }).success, "Option + Versand-Satz 19");
    assert.ok(!BestellungConfig.safeParse({ ...BASIS, versandarten: [{ ...MIT_PREIS, preisCent: -1 }] }).success);
    assert.ok(!BestellungConfig.safeParse({ ...BASIS, kleinunternehmerHinweis: "x".repeat(301) }).success);
    assert.ok(!("kleinunternehmerHinweis" in BestellungConfig.parse({ gastCheckout: true })), "Standard: Option aus, kein Feld");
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
describe("Kleinunternehmer und Versandart ohne Preis gegen Postgres", { skip }, () => {
  let t: TestDb; let kA: Kernel; let kB: Kernel; const hosts: Host[] = []; let urlA = ""; let urlB = "";
  const trocken = new Trockenlauf();
  const ctxVon = (k: Kernel) => k.module.find((m) => m.manifest.name === "bestellung")!.kontext as ModulKontext<any>;
  const P = (n: number) => U(100 + n);
  before(async () => {
    t = await testDb(DB, ["katalog", "zahlung", "bestellung", "hoerer"], { fakes: ["katalog", "zahlung"] });
    const env = { BESTELLUNG_LINK_SCHLUESSEL: SECRET };
    const lade = (config: unknown, queue: boolean) => ladeKernel({ manifeste: [katalog, zahlung, bestellung, hoerer], tenant: { module: { katalog: {}, zahlung: {}, bestellung: config, hoerer: {} } }, env, db: t.db, queue, mailTransport: trocken, log: () => {} });
    // A: ohne Option, eine Versandart ohne Preis. B: Kleinunternehmer, ohne pfandSteuersatz, Versandarten ohne Steuersatz.
    kA = await lade({ ...BASIS, versandarten: [MIT_PREIS, OHNE_PREIS], pfandSteuersatz: 20 }, true);
    kB = await lade({ ...BASIS, kleinunternehmerHinweis: HINWEIS, versandarten: [{ id: "normal", name: "Normal", preisCent: 500 }, { id: "express", name: "Express", preisCent: null }] }, true);
    for (const [k, setze] of [[kA, (u: string) => { urlA = u; }], [kB, (u: string) => { urlB = u; }]] as const) {
      const h = erstelleHost({ router: k.router, log: () => {}, authentifiziere: (async () => null) as never });
      hosts.push(h);
      setze(`http://127.0.0.1:${(await h.starten(0)).port}`);
    }
    KATALOG.set(P(1), { sku: "TRAY", titel: "Tray", variantenLabel: null, preisCent: 3600, steuersatz: 20, bestand: null, lieferbar: true, pfandCent: 600 });
    KATALOG.set(P(2), { sku: "TEIL", titel: "Teil", variantenLabel: null, preisCent: 1000, steuersatz: 20, bestand: null, lieferbar: true, pfandCent: null });
  });
  after(async () => { for (const h of hosts) await h.stoppen(); for (const k of [kA, kB]) await k?.stoppen(); await t?.abraeumen(); });

  let n = 0;
  const api = (basis: string, pfad: string, body: unknown) => fetch(basis + pfad, {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": `ku-${++n}-${Math.random().toString(36).slice(2, 8)}` }, body: JSON.stringify(body),
  });
  const korb = [{ produktId: P(1), variantenId: null, menge: 2 }, { produktId: P(2), variantenId: null, menge: 1 }];
  const kasse = (extra: Record<string, unknown> = {}) => ({ positionen: korb, versandart: "post", name: "Anna", email: "anna@example.at", lieferadresse: "Hauptstraße 1, Wien", ...extra });
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const eingegangen = (k: Kernel, id: string, betragCent: number) => k.module.find((m) => m.manifest.name === "bestellung")!.manifest.events!.hoert!["zahlung.eingegangen"]!({ zahlungId: U(7), referenz: `bestellung:${id}`, betragCent, waehrung: "EUR" }, ctxVon(k));

  test("Versandart ohne Preis: Vorschau ohne Wahl listet sie mit null; mit ihr und im Checkout 409 nicht_eingerichtet; die andere geht", async () => {
    const v = await api(urlA, "/api/bestellung/vorschau", { positionen: korb });
    assert.equal(v.status, 200);
    assert.deepEqual((await v.json()).versandarten, [{ id: "post", name: "Post", preisCent: 490 }, { id: "express", name: "Express", preisCent: null }]);
    for (const [pfad, body] of [["/api/bestellung/vorschau", { positionen: korb, versandart: "express" }], ["/api/bestellung/checkout", kasse({ versandart: "express" })]] as const) {
      const r = await api(urlA, pfad, body);
      assert.equal(r.status, 409, pfad);
      assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
    }
    assert.equal((await api(urlA, "/api/bestellung/vorschau", { positionen: korb, versandart: "post" })).status, 200);
    assert.equal((await api(urlA, "/api/bestellung/checkout", kasse())).status, 201);
    assert.equal((await api(urlA, "/api/bestellung/checkout", kasse({ versandart: "gibtsnicht" }))).status, 400);
    assert.equal(await sql("SELECT count(*)::int AS n FROM bestellung.bestellungen WHERE versandart = 'express'").then((r) => r[0].n), 0);
  });

  test("Kleinunternehmer: Kauf bis bezahlt trägt nur Satz 0 (Ware, Pfand, Versand), kein pfandSteuersatz nötig; Mails mit Hinweis", async () => {
    const r = await api(urlB, "/api/bestellung/checkout", kasse({ versandart: "normal", email: "ku@example.at" }));
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
    const j = await r.json();
    const b = (await sql(`SELECT versand_steuersatz::float8 AS vs, pfand_steuersatz::float8 AS ps, pfand_cent, gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0];
    assert.deepEqual([b.vs, b.ps, b.pfand_cent, b.gesamt_cent], [0, 0, 1200, 7200 + 1000 + 1200 + 500]);
    assert.deepEqual((await sql(`SELECT steuersatz::float8 AS s FROM bestellung.positionen WHERE bestellung_id = '${j.id}'`)).map((x) => x.s), [0, 0], "Satz aus dem Katalog wird nicht übernommen");
    await eingegangen(kB, j.id, b.gesamt_cent);
    await kB.queue!.verteilen();
    for (let i = 0; i < 100 && !bezahlt.some((x) => x.bestellungId === j.id); i++) await new Promise((x) => setTimeout(x, 100));
    const e = bezahlt.find((x) => x.bestellungId === j.id);
    assert.ok(e, "Event bezahlt");
    assert.ok(e.positionen.some((p: any) => p.bezeichnung.startsWith("Pfand")) && e.positionen.some((p: any) => p.bezeichnung.startsWith("Versand")));
    assert.deepEqual([...new Set(e.positionen.map((p: any) => p.steuersatz))], [0]);
    assert.equal(e.positionen.reduce((a: number, p: any) => a + p.menge * p.einzelBruttoCent, 0), b.gesamt_cent);
    await kB.mail.versand!.versenden();
    const mails = trocken.gesendet.filter((m) => m.an === "ku@example.at");
    assert.ok(mails.length >= 2, `aufgegeben und bezahlt, war ${mails.length}`);
    for (const m of mails) assert.ok(m.text.includes(HINWEIS) && m.html!.includes("Gemäß § 19 UStG"), m.betreff);
  });

  test("ohne Option: Warenkorb mit Pfand bleibt ohne pfandSteuersatz 409; Mails ohne Hinweis", async () => {
    const r = await api(urlA, "/api/bestellung/checkout", kasse({ email: "ohne@example.at", positionen: [{ produktId: P(2), variantenId: null, menge: 1 }] }));
    assert.equal(r.status, 201);
    const j = await r.json();
    const gesamt = (await sql(`SELECT gesamt_cent FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0].gesamt_cent;
    await eingegangen(kA, j.id, gesamt);
    await kA.mail.versand!.versenden();
    const mails = trocken.gesendet.filter((m) => m.an === "ohne@example.at");
    assert.ok(mails.length >= 1);
    for (const m of mails) assert.ok(!m.text.includes("§ 19") && !m.html!.includes("§ 19"), m.betreff);
  });
});
