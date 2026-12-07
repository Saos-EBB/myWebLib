import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul } from "../manifest";
import { zip } from "./zip";
import { erstelleHost, type Host } from "../http/host";
import { ladeKernel, type Kernel } from "../kernel";
import { testDb, TEST_PG, type TestDb } from "../testdb";

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const UNZIP = spawnSync("unzip", ["-v"]).status === 0;

/** Entpackt mit Info-ZIP (unabhängig vom eigenen Schreiber): Dateiname → Inhalt. */
function entpacke(datei: Buffer): Record<string, string> {
  const pfad = join(mkdtempSync(join(tmpdir(), "zip-")), "a.zip");
  writeFileSync(pfad, datei);
  const test = spawnSync("unzip", ["-tq", pfad], { encoding: "utf8" });
  assert.equal(test.status, 0, test.stdout + test.stderr);
  const namen = spawnSync("unzip", ["-Z1", pfad], { encoding: "utf8" }).stdout.trim().split("\n");
  return Object.fromEntries(namen.map((n) => [n, spawnSync("unzip", ["-p", pfad, n], { encoding: "utf8" }).stdout]));
}

describe("ZIP-Schreiber", { skip: UNZIP ? false : "unzip fehlt" }, () => {
  test("unzip -t prüft CRC und Format; Umlaute und leere Datei", () => {
    const z = zip([{ name: "a.json", inhalt: Buffer.from('{"ä":"ö"}') }, { name: "leer.txt", inhalt: Buffer.alloc(0) }, { name: "gross.txt", inhalt: Buffer.from("x".repeat(100_000)) }]);
    const inhalt = entpacke(z);
    assert.deepEqual(Object.keys(inhalt), ["a.json", "leer.txt", "gross.txt"]);
    assert.equal(inhalt["a.json"], '{"ä":"ö"}');
    assert.equal(inhalt["gross.txt"]!.length, 100_000);
    assert.throws(() => zip([{ name: "../boese", inhalt: Buffer.alloc(1) }]), /nicht erlaubt/);
  });
});

describe("DSGVO: Einwilligungen und Export gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";
  const notizen = defineModul({
    name: "notizen", version: "0.1.0", zweck: "Notizen je Person.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
    daten: [{ tabelle: "notizen", personenbezug: ["text"], zweck: "Notizen", aufbewahrung: "bis-loeschung" }],
    export: async (id) => ({ notizen: [`Notiz von ${id}`] }), loeschen: async () => {}, smoke: async () => {},
  });

  before(async () => {
    t = await testDb("kernel_dsgvo_test", ["notizen"]);
    k = await ladeKernel({ manifeste: [notizen], log: () => {}, db: t.db,
      tenant: { module: { notizen: {}, konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 } } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const json = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: json, body: JSON.stringify({ email: "e@x.at", passwort: "einwilligung-pw-1" }) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify({ email: "e@x.at", passwort: "einwilligung-pw-1" }) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (body: unknown, c = cookie) => fetch(`${url}/api/dsgvo/einwilligungen`, {
    method: "POST", headers: { "content-type": "application/json", ...(c ? { cookie: c } : {}) }, body: JSON.stringify(body),
  });

  test("erteilen und widerrufen: neueste Zeile zählt, alle bleiben als Nachweis", async () => {
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: true }, "")).status, 401);
    assert.equal((await post({ zweck: "Newsletter!", version: "1", erteilt: true })).status, 400);
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: true })).status, 201);
    assert.equal((await post({ zweck: "statistik", version: "2026-12", erteilt: true })).status, 201);
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: false })).status, 201);
    const stand = await (await fetch(`${url}/api/dsgvo/einwilligungen`, { headers: { cookie } })).json();
    assert.deepEqual(stand.map((e: { zweck: string; version: string; erteilt: boolean }) => [e.zweck, e.version, e.erteilt]),
      [["newsletter", "1", false], ["statistik", "2026-12", true]]);
    const dsgvo = k.module.find((m) => m.manifest.name === "dsgvo")!;
    const id = (await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).nutzer.id;
    const daten = await dsgvo.manifest.export!(id, dsgvo.kontext) as { einwilligungen: unknown[] };
    assert.equal(daten.einwilligungen.length, 3);
  });

  test("Export: Job sammelt alle Module ins ZIP, nur für sich selbst abrufbar, einer gleichzeitig", { skip: UNZIP ? false : "unzip fehlt" }, async () => {
    assert.equal((await fetch(`${url}/api/dsgvo/export`, { method: "POST" })).status, 401);
    const r = await fetch(`${url}/api/dsgvo/export`, { method: "POST", headers: { cookie } });
    assert.equal(r.status, 202);
    const { id } = await r.json();
    const zweiter = await fetch(`${url}/api/dsgvo/export`, { method: "POST", headers: { cookie } });
    // Entweder läuft der erste noch (400), oder er ist schon fertig (202): nie zwei wartende.
    assert.ok([202, 400].includes(zweiter.status));
    let liste: { id: string; status: string }[] = [];
    for (let i = 0; i < 150; i++) {
      liste = await (await fetch(`${url}/api/dsgvo/export`, { headers: { cookie } })).json();
      if (liste.find((e) => e.id === id)?.status === "fertig") break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(liste.find((e) => e.id === id)?.status, "fertig");
    const d = await fetch(`${url}/api/dsgvo/export/${id}`, { headers: { cookie } });
    assert.equal(d.status, 200);
    assert.equal(d.headers.get("content-type"), "application/zip");
    const inhalt = entpacke(Buffer.from(await d.arrayBuffer()));
    assert.deepEqual(Object.keys(inhalt), ["LIESMICH.txt", "konto.json", "dsgvo.json", "notizen.json"]);
    assert.equal(JSON.parse(inhalt["konto.json"]!).nutzer.email, "e@x.at");
    assert.equal(JSON.parse(inhalt["dsgvo.json"]!).einwilligungen.length, 3);
    assert.match(inhalt["notizen.json"]!, /Notiz von/);
    assert.match(inhalt["LIESMICH.txt"]!, /Art\. 15/);
    // Anderer Nutzer: 404
    const json = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: json, body: JSON.stringify({ email: "f@x.at", passwort: "einwilligung-pw-2" }) });
    const f = (await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify({ email: "f@x.at", passwort: "einwilligung-pw-2" }) })).headers.get("set-cookie")!.split(";")[0]!;
    assert.equal((await fetch(`${url}/api/dsgvo/export/${id}`, { headers: { cookie: f } })).status, 404);
    assert.equal((await fetch(`${url}/api/dsgvo/export/kaputt`, { headers: { cookie } })).status, 404);
  });

  test("nur anhängen: die Modul-Rolle darf nicht ändern; Löschen entfernt alles des Nutzers", async () => {
    const dsgvo = k.module.find((m) => m.manifest.name === "dsgvo")!;
    await assert.rejects(dsgvo.kontext.db!.tx(null, (c) => c.query("UPDATE einwilligungen SET erteilt = true")), /permission denied/);
    const id = (await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).nutzer.id;
    await dsgvo.manifest.loeschen!(id, dsgvo.kontext);
    assert.deepEqual(await (await fetch(`${url}/api/dsgvo/einwilligungen`, { headers: { cookie } })).json(), []);
  });
});
