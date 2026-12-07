import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import llm, { einstufen, ERLAUBTE_MODELLE, rufe, setzeAnbieter, type LlmConfig } from "./index";
import { cacheSchluessel, einstufPrompt, leseUrteil } from "./einstufen";
import { FakeAnbieter } from "./anbieter";

const ohneDb = async (config: unknown = {}) => {
  const k = await ladeKernel({ manifeste: [llm], tenant: { module: { llm: config } }, env: {}, log: () => {} });
  return k.module.find((m) => m.manifest.name === "llm")!.kontext as ModulKontext<LlmConfig>;
};

describe("llm ohne DB", () => {
  test("Manifest gültig, Strukturtest leer, Standard: Fake-Anbieter", async () => {
    assert.deepEqual(pruefeManifest(llm), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
    const ctx = await ohneDb();
    assert.deepEqual(ctx.config.anbieter, { art: "fake" });
    await llm.smoke(ctx);
  });

  test("nur Modelle aus der Lizenz-Liste, nur bekannte Anbieter, keine Server-URL", async () => {
    for (const c of [{ modelle: { erzeugen: "llama-3-70b" } }, { modelle: { einstufen: "toString" } }, { anbieter: { art: "openai", url: "http://x" } }, { url: "http://x" }]) {
      await assert.rejects(ohneDb(c), /llm/, JSON.stringify(c));
    }
    for (const [name, e] of Object.entries(ERLAUBTE_MODELLE)) assert.ok(["MIT", "Apache-2.0"].includes(e.lizenz) && e.beleg, name);
  });

  test("Fake: Antwort aus der Config, sonst Echo, Tokens gezählt", async () => {
    const ctx = await ohneDb({ anbieter: { art: "fake", antworten: { "Ist das Spam?": "A" } } });
    assert.deepEqual(await rufe(ctx, "einstufen", { nachrichten: [{ rolle: "system", text: "Antworte A oder B" }, { rolle: "nutzer", text: "Ist das Spam?" }] }),
      { text: "A", tokensEin: 7, tokensAus: 1 });
    assert.equal((await rufe(ctx, "erzeugen", { nachrichten: [{ rolle: "nutzer", text: "hallo" }] })).text, "echo: hallo");
  });

  test("Server weg: Fehler, nach 5 in Folge Fehlerbremse (503) ohne den Server zu fragen; smoke rot", async () => {
    const ctx = await ohneDb();
    let anfragen = 0;
    const kaputt = new FakeAnbieter({ fehler: true });
    setzeAnbieter(ctx, { art: "fake", modelle: () => kaputt.modelle(), erzeugen: (a) => { anfragen++; return kaputt.erzeugen(a); } });
    for (let i = 0; i < 5; i++) await assert.rejects(rufe(ctx, "erzeugen", { nachrichten: [] }), /Fake-Server aus/);
    await assert.rejects(rufe(ctx, "erzeugen", { nachrichten: [] }), (e: { status?: number }) => e.status === 503);
    assert.equal(anfragen, 5);
    await assert.rejects(llm.smoke(ctx), /nicht erreichbar/);
  });

  test("smoke rot, wenn das konfigurierte Modell nicht geladen ist", async () => {
    const ctx = await ohneDb();
    setzeAnbieter(ctx, new FakeAnbieter({ modelle: ["anderes"] }));
    await assert.rejects(llm.smoke(ctx), /nicht geladen: fake/);
  });
});

describe("llm: Einstufen", () => {
  test("Prompt: Buchstaben-Liste, Text als Nutzer, Antwort angefangen", () => {
    const p = einstufPrompt("Kauf jetzt!", ["spam", "ok"]);
    assert.match(p[0]!.text, /A\) spam\nB\) ok$/);
    assert.deepEqual(p.slice(1), [{ rolle: "nutzer", text: "Kauf jetzt!" }, { rolle: "assistent", text: "Kategorie:" }]);
  });
  test("Antwort lesen: Buchstabe, Klein, Klammer; außerhalb, Wort, leer → null", () => {
    const l = ["spam", "ok", "unklar"];
    for (const [a, e] of [["A", "spam"], [" b", "ok"], ["(C)", "unklar"], ["B) ok", "ok"], ["D", null], ["Ja", null], ["", null], ["1", null]] as const) {
      assert.equal(leseUrteil(a, l), e, JSON.stringify(a));
    }
  });
  test("Cache-Schlüssel hängt an Modell, Reihenfolge der Kategorien und Text", () => {
    const k = cacheSchluessel("m", ["a", "b"], "t");
    assert.equal(k.length, 32);
    assert.ok(!k.equals(cacheSchluessel("m", ["b", "a"], "t")));
    assert.ok(!k.equals(cacheSchluessel("n", ["a", "b"], "t")));
    assert.ok(!k.equals(cacheSchluessel("m", ["a", "b"], "t2")));
  });
  test("ohne DB: Fake-Antwort wird zum Label, unklar wirft, falsche Kategorien werfen", async () => {
    const ctx = await ohneDb({ anbieter: { art: "fake", antworten: { "Kauf jetzt!": "A", "Hallo": "Vielleicht" } } });
    assert.deepEqual(await einstufen(ctx, "Kauf jetzt!", ["spam", "ok"]), { label: "spam", ausCache: false });
    await assert.rejects(einstufen(ctx, "Hallo", ["spam", "ok"]), /keine gültige Kategorie/);
    await assert.rejects(einstufen(ctx, "x", ["nur eine"]), /2 bis 26/);
    await assert.rejects(einstufen(ctx, "x", ["a", "a"]), /doppelt/);
  });
});

describe("llm gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<LlmConfig>;

  before(async () => {
    t = await testDb("llm_test", ["llm"]);
    k = await ladeKernel({ manifeste: [llm], tenant: { module: { llm: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "llm")!.kontext as ModulKontext<LlmConfig>;
    const rechte: Record<string, ReadonlySet<string>> = { admin: new Set(["llm.einstellen"]), gast: new Set() };
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const r = rechte[String(req.headers["x-test"])];
      return r ? { id: "9c8f5c1e-1111-4222-8333-444455556666", rechte: r } : null;
    } });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("Protokoll nur Metadaten: kein Prompt, keine Antwort; Status zeigt Zahlen; ohne Recht 403", async () => {
    assert.equal((await k.smoke()).ok, true);
    await rufe(ctx, "erzeugen", { nachrichten: [{ rolle: "nutzer", text: "GEHEIMER Kundentext" }] });
    await rufe(ctx, "einstufen", { nachrichten: [{ rolle: "nutzer", text: "noch ein GEHEIMER Text" }] });
    const dump = await admin("SELECT row_to_json(a)::text AS z FROM llm.aufrufe a", "llm_test");
    assert.equal(dump.rows.length, 2);
    for (const r of dump.rows) assert.ok(!/GEHEIM|echo/.test(r.z), r.z);

    const s = await (await fetch(`${basis}/api/llm/status`, { headers: { "x-test": "admin" } })).json();
    assert.equal(s.erreichbar, true);
    assert.deepEqual(s.modelle.erzeugen, { name: "fake", lizenz: "MIT", geladen: true });
    assert.deepEqual(s.letzte24h, [{ zweck: "einstufen", anzahl: 1, fehler: 0 }, { zweck: "erzeugen", anzahl: 1, fehler: 0 }]);
    assert.equal((await fetch(`${basis}/api/llm/status`, { headers: { "x-test": "gast" } })).status, 403);
    assert.equal((await fetch(`${basis}/api/llm/status`)).status, 401);
  });

  test("Einstufen mit Cache: zweite Frage ohne Modellaufruf, nur Hash in der DB, unklare Antwort nicht gecacht", async () => {
    let aufrufe = 0;
    const fake = new FakeAnbieter({ antworten: { "Gewinne ein iPhone, GEHEIM!": "A", "???": "x" } });
    setzeAnbieter(ctx, { art: "fake", modelle: () => fake.modelle(), erzeugen: (a) => { aufrufe++; return fake.erzeugen(a); } });
    const labels = ["spam", "ok"];
    assert.deepEqual(await einstufen(ctx, "Gewinne ein iPhone, GEHEIM!", labels), { label: "spam", ausCache: false });
    assert.deepEqual(await einstufen(ctx, "Gewinne ein iPhone, GEHEIM!", labels), { label: "spam", ausCache: true });
    assert.equal(aufrufe, 1);
    // Andere Reihenfolge = andere Buchstaben = neuer Aufruf
    assert.deepEqual(await einstufen(ctx, "Gewinne ein iPhone, GEHEIM!", ["ok", "spam"]), { label: "ok", ausCache: false });
    assert.equal(aufrufe, 2);
    await assert.rejects(einstufen(ctx, "???", labels));
    await assert.rejects(einstufen(ctx, "???", labels));
    assert.equal(aufrufe, 4);
    const dump = await admin("SELECT row_to_json(u)::text AS z FROM llm.urteile_cache u", "llm_test");
    assert.equal(dump.rows.length, 2);
    for (const r of dump.rows) assert.ok(!/GEHEIM|iPhone/.test(r.z), r.z);
    assert.deepEqual(await llm.export!("9c8f5c1e-1111-4222-8333-444455556666", ctx), []);
  });

  test("Aufräumen: Protokoll nach 90, Urteile nach 30 Tagen", async () => {
    await admin("UPDATE llm.aufrufe SET zeit = now() - interval '91 days' WHERE zweck = 'erzeugen'", "llm_test");
    await admin("UPDATE llm.urteile_cache SET zeit = now() - interval '31 days' WHERE label = 'ok'", "llm_test");
    await llm.jobs!.aufraeumen!.handler({}, ctx);
    const a = await admin("SELECT DISTINCT zweck FROM llm.aufrufe", "llm_test");
    assert.deepEqual(a.rows.map((r: { zweck: string }) => r.zweck), ["einstufen"]);
    const u = await admin("SELECT label FROM llm.urteile_cache", "llm_test");
    assert.deepEqual(u.rows.map((r: { label: string }) => r.label), ["spam"]);
  });
});
