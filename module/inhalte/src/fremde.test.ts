// U-s2: öffentliche Leseroute, Blöcke anderer Module (Port bloecke_pruefen), Menü und Fußzeile in der Config.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import inhalte, { InhalteConfig, pruefeBloecke } from "./index";
import { bloeckeSchema } from "./bloecke";

/** Fake `bestellung` (Strukturregel: kein Import zwischen Modulen): derselbe Port wie das echte Modul, einfache Prüfung. */
const aufrufe: unknown[] = [];
const bestellung = defineModul({
  name: "bestellung", version: "0.1.0", zweck: "Test-Anbieter von bloecke_pruefen.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  ports: { bloecke_pruefen: {
    ein: z.object({ bloecke: z.array(z.object({ typ: z.string(), daten: z.unknown() }).strict()) }).strict(),
    aus: z.any(),
    fn: (ein: { bloecke: { typ: string; daten: any }[] }) => {
      aufrufe.push(ein);
      const fehler = ein.bloecke.flatMap((b, i) => (typeof b.daten?.produkt === "string" && /^[a-z0-9-]+$/.test(b.daten.produkt) ? [] : [{ pfad: `${i}.daten.produkt`, meldung: "produkt: Slug erwartet" }]));
      return fehler.length ? { ok: false, fehler } : { ok: true };
    },
  } },
});

const KAUFEN = (produkt: unknown) => ({ typ: "bestellung.kaufen", daten: { produkt } });
const TEXT = { typ: "inhalte.text", daten: { text: "Hallo" } };
const BUEHNE = (bloecke: unknown[]) => ({ typ: "inhalte.buehne3d", daten: { szene: "x", label: "X", schritte: [{ titel: "Eins" }, { titel: "Zwei", bloecke }] } });

describe("inhalte: Config und Schema (U-s2)", () => {
  test("rahmen.fusslinks (U-s3): nur /pfad, höchstens 6, strict", () => {
    assert.ok(InhalteConfig.safeParse({ rahmen: { fusslinks: [{ label: "Widerruf", pfad: "/widerruf" }] } }).success);
    for (const falsch of [[{ label: "x", pfad: "#anker" }], [{ label: "x", pfad: "https://fremd.example/" }], [{ label: "x", pfad: "/a", extra: 1 }], Array.from({ length: 7 }, (_, i) => ({ label: "x", pfad: `/a${i}` }))]) {
      assert.ok(!InhalteConfig.safeParse({ rahmen: { fusslinks: falsch } }).success, JSON.stringify(falsch));
    }
  });
  test("fremdeBloecke: Standard leer, Format <modul>.<name>, keine Doppelten", () => {
    assert.deepEqual(InhalteConfig.parse({}).fremdeBloecke, []);
    assert.ok(InhalteConfig.safeParse({ fremdeBloecke: ["bestellung.kaufen"], rahmen: { navigation: [{ label: "Sorten", pfad: "#story-2" }], fusszeile: "Demo" } }).success);
    for (const falsch of [{ fremdeBloecke: ["kaufen"] }, { fremdeBloecke: ["a.b", "a.b"] }]) {
      assert.ok(!InhalteConfig.safeParse(falsch).success, JSON.stringify(falsch));
    }
  });
  test("Schema: fremder Typ nur mit Eintrag in fremde; je Schritt höchstens 5 fremde Blöcke; Anker nur a-z", () => {
    assert.ok(!bloeckeSchema(undefined, []).safeParse([KAUFEN("tray")]).success);
    assert.ok(bloeckeSchema(undefined, ["bestellung.kaufen"]).safeParse([KAUFEN("tray"), TEXT]).success);
    assert.ok(bloeckeSchema().safeParse([BUEHNE([KAUFEN("a")])]).success, "Schritt-Hülle ist geprüft, Inhalt prüft das Modul");
    assert.ok(!bloeckeSchema().safeParse([BUEHNE(Array.from({ length: 6 }, () => KAUFEN("a")))]).success);
    assert.ok(!bloeckeSchema().safeParse([BUEHNE([{ typ: "KAUFEN", daten: {} }])]).success);
    assert.ok(!bloeckeSchema().safeParse([{ typ: "inhalte.fakten", daten: { eintraege: [{ label: "a", wert: "b" }], anker: "A b" } }]).success);
    assert.equal(pruefeBloecke(["inhalte.text"], [KAUFEN("x")], ["bestellung.kaufen"]).ok, true);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
describe("inhalte öffentlich und fremde Blöcke gegen Postgres", { skip }, () => {
  const DB = "modul_inhalte_fremde_test";
  const TOKEN = "b".repeat(64);
  let t: TestDb; let k: Kernel; let kOhne: Kernel; let host: Host; let hostOhne: Host; let url = ""; let urlOhne = ""; let cookie = ""; let cookieOhne = "";
  const json = { "content-type": "application/json" };
  const tenant = (inhalteConfig: unknown, mitBestellung: boolean) => ({ module: { konto: { hibp: false, cookieUnsicher: true }, inhalte: inhalteConfig, ...(mitBestellung ? { bestellung: {} } : {}) } });

  before(async () => {
    t = await testDb(DB, ["konto", "inhalte", "bestellung"], { fakes: ["bestellung"] });
    const cfg = { fremdeBloecke: ["bestellung.kaufen", "bestellung.zubehoer"], rahmen: { navigation: [{ label: "Sorten", pfad: "#story-1" }], fusszeile: "Demo-Seite" } };
    k = await ladeKernel({ manifeste: [inhalte, bestellung], log: () => {}, db: t.db, env: { SETUP_TOKEN: TOKEN }, queue: false, tenant: tenant(cfg, true) });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const owner = { email: "owner@example.at", passwort: "owner-passwort-1" };
    assert.equal((await fetch(`${url}/api/konto/setup`, { method: "POST", headers: { ...json, "x-setup-token": TOKEN }, body: JSON.stringify(owner) })).status, 201);
    cookie = (await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify(owner) })).headers.get("set-cookie")!.split(";")[0]!;
    // Zweiter Kernel auf derselben DB: gleiche Config, aber bestellung ist nicht aktiv.
    kOhne = await ladeKernel({ manifeste: [inhalte, bestellung], log: () => {}, db: t.db, env: { SETUP_TOKEN: TOKEN }, queue: false, tenant: tenant(cfg, false) });
    hostOhne = erstelleHost({ router: kOhne.router, log: () => {}, authentifiziere: kOhne.authentifiziere });
    urlOhne = `http://127.0.0.1:${(await hostOhne.starten(0)).port}`;
    cookieOhne = (await fetch(`${urlOhne}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify(owner) })).headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => { await host?.stoppen(); await hostOhne?.stoppen(); await k?.stoppen(); await kOhne?.stoppen(); await t?.abraeumen(); });

  const put = (pfad: string, body: unknown, basis = url, c = cookie) => fetch(`${basis}/api/inhalte/seiten/${pfad}`, { method: "PUT", headers: { ...json, cookie: c }, body: JSON.stringify(body) });
  const seite = (bloecke: unknown[], veroeffentlicht = true) => ({ titel: "Start", beschreibung: "", bloecke, veroeffentlicht });
  const pfade = async (r: Response) => ((await r.json()).fehler.details as { pfad: string; meldung: string }[]).map((d) => d.pfad);

  test("öffentliche Route: nur Veröffentlichtes, unveröffentlicht und unbekannt 404 (gleiche Antwort), Rahmen (Menü, Fußzeile) aus der Config", async () => {
    assert.equal((await put("start", seite([TEXT], true))).status, 200);
    assert.equal((await put("entwurf", seite([TEXT], false))).status, 200);
    const r = await fetch(`${url}/api/inhalte/seiten/start`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { pfad: "start", titel: "Start", beschreibung: "", bloecke: [TEXT], version: 1, rahmen: { navigation: [{ label: "Sorten", pfad: "#story-1" }], fusszeile: "Demo-Seite" } });
    const a = await fetch(`${url}/api/inhalte/seiten/entwurf`);
    const b = await fetch(`${url}/api/inhalte/seiten/gibtsnicht`);
    assert.equal(a.status, 404);
    assert.equal(b.status, 404);
    assert.equal((await a.json()).fehler.nachricht, (await b.json()).fehler.nachricht);
    assert.equal((await fetch(`${url}/api/inhalte/seiten/Gross`)).status, 400);
    assert.equal((await put("start", seite([TEXT]), url, "")).status, 401, "Schreiben bleibt geschützt");
  });

  test("fremder Block erlaubt und vom Port bestätigt → gespeichert (oben und im Schritt der 3D-Bühne)", async () => {
    aufrufe.length = 0;
    const r = await put("kaufen", seite([BUEHNE([KAUFEN("tray")]), KAUFEN("tray"), TEXT]));
    assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
    assert.equal(aufrufe.length, 1, "ein Aufruf je Modul mit allen Blöcken");
    assert.equal((aufrufe[0] as { bloecke: unknown[] }).bloecke.length, 2);
    const gespeichert = (await (await fetch(`${url}/api/inhalte/seiten/kaufen`)).json()).bloecke;
    assert.equal(gespeichert[0].daten.schritte[1].bloecke[0].typ, "bestellung.kaufen");
  });

  test("nicht in fremdeBloecke, Modul inaktiv, Port meldet Fehler → 400 mit Pfad, nichts gespeichert", async () => {
    const vorher = (await admin("SELECT count(*)::int AS n FROM inhalte.seiten", DB)).rows[0].n;
    // Typ nicht freigegeben (oben und im Schritt)
    const a = await put("x1", seite([{ typ: "bestellung.rabatt", daten: {} }]));
    assert.equal(a.status, 400);
    assert.deepEqual(await pfade(a), ["bloecke.0.typ"]);
    const b = await put("x2", seite([BUEHNE([{ typ: "bestellung.rabatt", daten: {} }])]));
    assert.equal(b.status, 400);
    assert.deepEqual(await pfade(b), ["bloecke.0.daten.schritte.1.bloecke.0.typ"]);
    // Port meldet Fehler: Pfad zeigt in die Daten
    const c = await put("x3", seite([TEXT, KAUFEN("Böse Zeichen!")]));
    assert.equal(c.status, 400);
    assert.deepEqual(await pfade(c), ["bloecke.1.daten.produkt"]);
    const d = await put("x4", seite([BUEHNE([KAUFEN("gut"), KAUFEN(5)])]));
    assert.deepEqual(await pfade(d), ["bloecke.0.daten.schritte.1.bloecke.1.daten.produkt"]);
    // Modul nicht aktiv: Fehler am Feld typ
    const e = await put("x5", seite([KAUFEN("tray")]), urlOhne, cookieOhne);
    assert.equal(e.status, 400);
    assert.deepEqual(await pfade(e), ["bloecke.0.typ"]);
    assert.match(JSON.stringify(await put("x6", seite([KAUFEN("tray")]), urlOhne, cookieOhne).then((x) => x.json())), /nicht aktiv/);
    assert.equal((await admin("SELECT count(*)::int AS n FROM inhalte.seiten", DB)).rows[0].n, vorher);
  });

  test("Port bloecke_pruefen und studio.freigegeben prüfen fremde Blöcke genauso", async () => {
    const ctx = k.module.find((m) => m.manifest.name === "inhalte")!.kontext as any;
    const p = (inhalte.ports as any).bloecke_pruefen;
    assert.deepEqual(await p.fn({ bloecke: [KAUFEN("tray")] }, ctx), { ok: true });
    const f = await p.fn({ bloecke: [TEXT, KAUFEN("Nein!")] }, ctx);
    assert.deepEqual(f.fehler.map((x: any) => x.pfad), ["1.daten.produkt"]);
    const hoeren = inhalte.events!.hoert!["studio.freigegeben"]!;
    const ev = { art: "seite", pfad: "frei", version: 1, titel: "Frei", beschreibung: "", bloecke: [KAUFEN("tray")] };
    await hoeren(ev, ctx);
    assert.equal((await admin("SELECT count(*)::int AS n FROM inhalte.seiten WHERE pfad = 'frei'", DB)).rows[0].n, 1);
    await hoeren({ ...ev, pfad: "frei2", bloecke: [KAUFEN("Nein!")] }, ctx);
    assert.equal((await admin("SELECT count(*)::int AS n FROM inhalte.seiten WHERE pfad = 'frei2'", DB)).rows[0].n, 0);
  });
});
