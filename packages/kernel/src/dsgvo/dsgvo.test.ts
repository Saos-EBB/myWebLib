import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul } from "../manifest";
import { zip } from "./zip";
import { erstelleHost, type Host } from "../http/host";
import { ladeKernel, type Kernel } from "../kernel";
import { admin, testDb, TEST_PG, type TestDb } from "../testdb";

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

describe("DSGVO: Löschen gegen Postgres", { skip }, () => {
  const DB = "kernel_dsgvo2_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";
  let wackelVersuche = 0;
  const geloescht: unknown[] = [];
  const dir = mkdtempSync(join(tmpdir(), "dsgvo-mig-"));
  mkdirSync(join(dir, "rechnungen"));
  writeFileSync(join(dir, "rechnungen", "001.sql"), [
    "-- rechnungen",
    "CREATE TABLE rechnungen (nr int PRIMARY KEY, nutzer_id uuid NOT NULL, name text NOT NULL, gesperrt boolean NOT NULL DEFAULT false);",
    "GRANT SELECT, INSERT, UPDATE ON rechnungen TO rechnungen;", ""].join("\n"));
  const rechnungen = defineModul({
    name: "rechnungen", version: "0.1.0", zweck: "Rechnungen.", braucht: [], rechte: [], routen: () => [], migrationen: join(dir, "rechnungen"), ui: {},
    daten: [{ tabelle: "rechnungen", personenbezug: ["name"], zweck: "Buchhaltung", aufbewahrung: "gesetzlich" }],
    export: async () => ({}), smoke: async () => {},
    // Gesetzliche Aufbewahrung: nicht löschen, sondern Namen entfernen und sperren.
    loeschen: async (id, ctx) => { await ctx.db!.tx(id, (c) => c.query("UPDATE rechnungen SET name = '[gelöscht]', gesperrt = true WHERE nutzer_id = $1", [id])); },
    events: { hoert: { "konto.geloescht": async (d) => { geloescht.push(d); } } },
  });
  const wackel = defineModul({
    name: "wackel", version: "0.1.0", zweck: "Scheitert beim ersten Löschen.", braucht: ["rechnungen"], rechte: [], routen: () => [], migrationen: [], ui: {},
    daten: [{ tabelle: "nichts", personenbezug: ["x"], zweck: "Test", aufbewahrung: "bis-loeschung" }],
    export: async () => ({}), smoke: async () => {},
    loeschen: async () => { if (++wackelVersuche === 1) throw new Error("Netz weg"); },
  });

  before(async () => {
    t = await testDb(DB, ["rechnungen", "wackel"]);
    k = await ladeKernel({ manifeste: [rechnungen, wackel], log: () => {}, db: t.db,
      tenant: { module: { rechnungen: {}, wackel: {}, konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 } } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const json = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: json, body: JSON.stringify({ email: "weg@x.at", passwort: "loeschen-pw-123" }) });
    cookie = (await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify({ email: "weg@x.at", passwort: "loeschen-pw-123" }) })).headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const loesche = (body: unknown) => fetch(`${url}/api/dsgvo/loeschen`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });

  test("Bestätigung und Passwort nötig; Löschen geht durch alle Module rückwärts, Rechnung bleibt gesperrt, Fehler wird wiederholt", async () => {
    const id = (await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).nutzer.id as string;
    const re = k.module.find((m) => m.manifest.name === "rechnungen")!;
    await re.kontext.db!.tx(id, (c) => c.query("INSERT INTO rechnungen VALUES (1, $1, 'Erika Muster')", [id]));
    await fetch(`${url}/api/dsgvo/einwilligungen`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ zweck: "newsletter", version: "1", erteilt: true }) });

    assert.equal((await loesche({ passwort: "loeschen-pw-123" })).status, 400);
    assert.equal((await loesche({ bestaetigen: true })).status, 403);
    assert.equal((await loesche({ bestaetigen: true, passwort: "falsch-falsch" })).status, 403);
    const r = await loesche({ bestaetigen: true, passwort: "loeschen-pw-123" });
    assert.equal(r.status, 202);

    let auftrag: { status: string; module: string[]; fehler: string | null } | undefined;
    for (let i = 0; i < 300; i++) {
      auftrag = (await admin("SELECT status, module, fehler FROM dsgvo.loeschauftraege", DB)).rows[0];
      if (auftrag?.status === "fertig") break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(auftrag?.status, "fertig");
    assert.equal(wackelVersuche, 2, "erster Versuch scheitert, pg-boss wiederholt");
    assert.deepEqual(auftrag?.module, ["wackel", "rechnungen", "dsgvo", "konto"]);
    assert.equal((await admin("SELECT count(*)::int AS n FROM konto.nutzer", DB)).rows[0].n, 0);
    assert.equal((await admin("SELECT count(*)::int AS n FROM dsgvo.einwilligungen", DB)).rows[0].n, 0);
    assert.deepEqual((await admin("SELECT name, gesperrt FROM rechnungen.rechnungen", DB)).rows, [{ name: "[gelöscht]", gesperrt: true }]);
    assert.equal((await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).status, 401);
    await k.queue!.verteilen();
    for (let i = 0; i < 100 && geloescht.length === 0; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual(geloescht, [{ id }]);
  });
});

describe("Verarbeitungsverzeichnis (Art. 30)", () => {
  test("aus allen aktiven Modulen, nur mit kernel.admin", async () => {
    const shop = defineModul({
      name: "shop", version: "0.1.0", zweck: "Verkauft.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
      daten: [{ tabelle: "bestellungen", personenbezug: ["name", "adresse|plz"], zweck: "Vertrag", aufbewahrung: "gesetzlich" },
              { tabelle: "warenkorb", personenbezug: ["artikel"], zweck: "Einkauf", aufbewahrung: { tage: 30 } }],
      export: async () => ({}), loeschen: async () => {}, smoke: async () => {},
    });
    const k = await ladeKernel({ manifeste: [shop, defineModul({ ...shop, name: "aus", daten: "keine", export: undefined, loeschen: undefined })], tenant: { module: { shop: {} } }, log: () => {} });
    const v = k.verarbeitungsverzeichnis;
    assert.deepEqual(v.eintraege.map((e) => e.tabelle), [
      "konto.nutzer", "konto.nutzer_rollen", "konto.totp", "konto.anmelde_tickets", "konto.passkeys", "konto.sitzungen",
      "dsgvo.exporte", "dsgvo.loeschauftraege", "dsgvo.einwilligungen", "shop.bestellungen", "shop.warenkorb"]);
    assert.match(v.markdown, /\| shop \| `shop.warenkorb` \| Einkauf \| artikel \| 30 Tage \|/);
    assert.match(v.markdown, /adresse\\\|plz/, "| in Zellen escapt");
    let rechte = new Set<string>();
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => ({ id: "u", rechte }) });
    const u = `http://127.0.0.1:${(await host.starten(0)).port}/api/kernel/verarbeitungsverzeichnis`;
    try {
      assert.equal((await fetch(u)).status, 403);
      rechte = new Set(["kernel.admin"]);
      assert.equal((await (await fetch(u)).json()).eintraege.length, 11);
    } finally {
      await host.stoppen();
    }
  });
});
