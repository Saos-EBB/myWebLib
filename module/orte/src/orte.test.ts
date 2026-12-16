import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, PortFehler, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { Client } from "pg";
import orte from "./index";
import { entfernungsStufe } from "./entfernung";
import { liesCsv } from "./csv";

/*
 * Akzeptanztests N-orte. DB-Teil nur mit KERNEL_TEST_PG (sonst sichtbar übersprungen, wie bei allen Modulen). Die
 * Instanz muss PostGIS haben (ziel-kernel.md, Testumgebung): fehlt es, schlägt `before` fehl, kein stilles Überspringen.
 * Fixture von Hand, Koordinaten gerundet, keine GeoNames-Datei im Repo.
 */

const DB = "orte_test";
const VERWALTER = "9c8f5c1e-1111-4222-8333-444455556666";
const ANNA = "4c8f5c1e-1111-4222-8333-444455556666";
const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  chef: { id: VERWALTER, rechte: new Set(["orte.verwalten"]) },
  anna: { id: ANNA, rechte: new Set() },
};

const KOPF = "name,country,region,population,lat,lng,is_capital\n";
const FIXTURE = KOPF + [
  "Wien,Austria,Wien,1900000,48.2082,16.3738,True",
  "Linz,Austria,Oberösterreich,207000,48.3069,14.2858,False",
  "Wels,Austria,Oberösterreich,62000,48.1575,14.0289,False",
  "Enns,Austria,Oberösterreich,12000,48.2133,14.4733,False",
  "Graz,Austria,Steiermark,290000,47.0707,15.4395,False",
  "Salzburg,Austria,Salzburg,155000,47.8095,13.0550,False",
  "Ober_Dorf,Austria,,,47.0000,12.0000,False",
  "Prozent%Stadt,Austria,,500,47.5000,12.5000,False",
  "Berlin,Germany,Berlin,3600000,52.5200,13.4050,True",
  'Skopje,"Macedonia, The former Yugoslav Rep. of",,500000,42.0000,21.4300,True',
  "Paris,France,Île-de-France,2100000,48.8566,2.3522,True",
  ",Austria,,100,48.0000,14.0000,False",
  "Irrstadt,Austria,,100,200,14.0000,False",
].join("\n") + "\n";
const GUELTIG = 10;

const LAENDER = ["Austria", "Germany", "Macedonia, The former Yugoslav Rep. of"];

describe("entfernungsStufe", () => {
  test("Grenzen: 4,99 → <5, 5 → <10, 49,9 → <50, 50 → >50", () => {
    assert.equal(entfernungsStufe(0), "<5");
    assert.equal(entfernungsStufe(4.99), "<5");
    assert.equal(entfernungsStufe(5), "<10");
    assert.equal(entfernungsStufe(9.99), "<10");
    assert.equal(entfernungsStufe(10), "<25");
    assert.equal(entfernungsStufe(24.99), "<25");
    assert.equal(entfernungsStufe(25), "<50");
    assert.equal(entfernungsStufe(49.9), "<50");
    assert.equal(entfernungsStufe(50), ">50");
    assert.equal(entfernungsStufe(12000), ">50");
  });
});

describe("liesCsv", () => {
  test("Fixture: gültige Zeilen, Fehler mit Zeilennummer und Grund ohne Zeileninhalt, Komma im Feld", () => {
    const r = liesCsv(FIXTURE, { laender: null });
    assert.equal(r.zeilen.length, GUELTIG + 1, "Paris ist ohne Filter gültig");
    assert.deepEqual(r.fehler.map((f) => f.zeile), [13, 14]);
    for (const f of r.fehler) assert.equal(typeof f.grund, "string");
    assert.doesNotMatch(JSON.stringify(r.fehler), /Irrstadt|Austria/);
    assert.equal(r.zeilen.find((z) => z.name === "Skopje")!.land, "Macedonia, The former Yugoslav Rep. of");
    assert.deepEqual(r.zeilen.find((z) => z.name === "Wien"), { name: "Wien", land: "Austria", region: "Wien", einwohner: 1900000, lat: 48.2082, lng: 16.3738, hauptstadt: true });
    assert.equal(r.zeilen.find((z) => z.name === "Ober_Dorf")!.einwohner, null);
    assert.equal(r.zeilen.find((z) => z.name === "Ober_Dorf")!.region, null);
  });
  test("laender filtert (uebersprungen), Kopfzeile Pflicht, BOM und CRLF", () => {
    const r = liesCsv(FIXTURE, { laender: LAENDER });
    assert.equal(r.zeilen.length, GUELTIG);
    assert.equal(r.uebersprungen, 1);
    assert.throws(() => liesCsv("Wien,Austria,Wien,1,48,16,True\n", { laender: null }), /Kopfzeile/);
    const crlf = liesCsv("﻿" + FIXTURE.replaceAll("\n", "\r\n"), { laender: null });
    assert.equal(crlf.zeilen.length, GUELTIG + 1);
  });
  test("Fehlerliste höchstens 50 Einträge", () => {
    const viele = KOPF + Array.from({ length: 80 }, () => ",Austria,,1,48,14,False").join("\n");
    const r = liesCsv(viele, { laender: null });
    assert.equal(r.fehler.length, 50);
    assert.equal(r.fehlerGesamt, 80);
  });
});

describe("orte: Manifest und Struktur", () => {
  test("Manifest gültig, kein Import aus anderen Modulen, Migration bricht ohne PostGIS mit Meldung ab", () => {
    assert.deepEqual(pruefeManifest(orte), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
    const sql = readFileSync(join(__dirname, "..", "sql", "001.sql"), "utf8");
    assert.match(sql, /extname = 'postgis'[\s\S]*RAISE EXCEPTION 'Extension postgis fehlt/);
    assert.match(readFileSync(join(__dirname, "..", "sql", "superuser.sql"), "utf8"), /CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public;/);
    assert.deepEqual(orte.ports && Object.keys(orte.ports), ["im_umkreis"]);
    assert.deepEqual(orte.rechte, ["orte.verwalten"]);
  });
});

async function hatPostgis(): Promise<boolean> {
  return ((await admin("SELECT 1 FROM pg_available_extensions WHERE name = 'postgis'")).rowCount ?? 0) > 0;
}

describe("orte gegen Postgres mit PostGIS", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ordner: string;
  let csv: string;
  let linz = 0;
  const kunde = defineModul({
    name: "kunde", version: "0.1.0", zweck: "Test-Aufrufer des Ports orte.im_umkreis.", braucht: [], nutzt: ["orte"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  } as any);

  const als = (wer?: string): Record<string, string> => (wer ? { "x-test": wer } : {});
  const suche = (q: string, wer?: string, land?: string) =>
    fetch(`${basis}/api/orte/suche?q=${encodeURIComponent(q)}${land ? `&land=${encodeURIComponent(land)}` : ""}`, { headers: als(wer) });
  const importieren = (wer?: string) => fetch(`${basis}/api/orte/import`, { method: "POST", headers: als(wer) });
  const umkreis = async (e: unknown): Promise<any> => {
    const ctx = k.module.find((m) => m.manifest.name === "kunde")!.kontext as any;
    const f = ctx.ports?.orte?.im_umkreis;
    assert.equal(typeof f, "function", "Port orte.im_umkreis fehlt");
    return f(e);
  };
  const ortId = async (name: string) => Number((await admin(`SELECT id FROM orte.ort WHERE name = '${name}'`, DB)).rows[0].id);
  const db = (name: string, fn: () => Promise<void>) => test(name, fn);

  before(async () => {
    if (!(await hatPostgis())) throw new Error("Test-Instanz braucht PostGIS, siehe docs/plan/ziel-kernel.md (Testumgebung)");
    ordner = mkdtempSync(join(tmpdir(), "orte-test-"));
    csv = join(ordner, "orte.csv");
    writeFileSync(csv, FIXTURE);
    t = await testDb(DB, ["orte", "kunde"]);
    k = await ladeKernel({
      manifeste: [orte, kunde],
      tenant: { module: { orte: { laender: LAENDER, datenquelle: csv }, kunde: {} } },
      env: {}, db: t.db, log: () => {},
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    if (ordner) rmSync(ordner, { recursive: true, force: true });
  });

  db("Import: Rechte, Zahlen, Fehlerliste, Audit ohne Pfad", async () => {
    assert.equal((await importieren()).status, 401);
    assert.equal((await importieren("anna")).status, 403);
    assert.equal((await fetch(`${basis}/api/orte/stand`)).status, 401);
    assert.equal((await fetch(`${basis}/api/orte/stand`, { headers: als("anna") })).status, 403);
    assert.deepEqual(await (await fetch(`${basis}/api/orte/stand`, { headers: als("chef") })).json(), { anzahl: 0, datenquelle: true });
    const r = await importieren("chef");
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.neu, GUELTIG);
    assert.equal(j.aktualisiert, 0);
    assert.equal(j.uebersprungen, 1, "Paris liegt außerhalb von laender");
    assert.deepEqual(j.fehler.map((f: { zeile: number }) => f.zeile), [13, 14]);
    assert.doesNotMatch(JSON.stringify(j), /Irrstadt/);
    assert.deepEqual(await (await fetch(`${basis}/api/orte/stand`, { headers: als("chef") })).json(), { anzahl: GUELTIG, datenquelle: true });
    const a = (await admin("SELECT akteur, aktion, details FROM kernel.audit WHERE modul = 'orte' ORDER BY id", DB)).rows;
    assert.equal(a.length, 1);
    assert.equal(a[0].aktion, "import");
    assert.equal(a[0].akteur, VERWALTER);
    assert.deepEqual(a[0].details, { neu: GUELTIG, aktualisiert: 0, uebersprungen: 1, fehler: 2 });
    assert.ok(!JSON.stringify(a).includes(ordner), "kein Pfad im Audit");
    const s = (await admin("SELECT land, punkt IS NOT NULL AS punkt, round(ST_X(punkt::geometry)::numeric, 4) AS x, round(ST_Y(punkt::geometry)::numeric, 4) AS y FROM orte.ort WHERE name = 'Wien'", DB)).rows[0];
    assert.deepEqual(s, { land: "Austria", punkt: true, x: "16.3738", y: "48.2082" }, "Länge zuerst");
    linz = await ortId("Linz");
  });

  db("zweiter Import: nichts neu, gleiche IDs; geänderte Einwohnerzahl → aktualisiert", async () => {
    const ids = async () => (await admin("SELECT name, id FROM orte.ort ORDER BY name", DB)).rows;
    const vorher = await ids();
    const j = await (await importieren("chef")).json();
    assert.equal(j.neu, 0);
    assert.equal(j.aktualisiert, 0);
    assert.deepEqual(await ids(), vorher);
    writeFileSync(csv, FIXTURE.replace("Linz,Austria,Oberösterreich,207000", "Linz,Austria,Oberösterreich,210000"));
    const j2 = await (await importieren("chef")).json();
    assert.deepEqual([j2.neu, j2.aktualisiert], [0, 1]);
    assert.equal((await admin("SELECT einwohner FROM orte.ort WHERE name = 'Linz'", DB)).rows[0].einwohner, 210000);
    assert.equal(await ortId("Linz"), linz);
    writeFileSync(csv, FIXTURE);
  });

  db("Import: Quelle fehlt oder nicht lesbar → 409 ohne Pfad; Ort bleibt, wenn die Zeile aus der Quelle verschwindet", async () => {
    rmSync(csv);
    const r = await importieren("chef");
    assert.equal(r.status, 409);
    const text = await r.text();
    assert.ok(!text.includes(ordner), "kein Pfad in der Antwort");
    assert.match(text, /konflikt/);
    writeFileSync(csv, KOPF + "Wien,Austria,Wien,1900000,48.2082,16.3738,True\n");
    await importieren("chef");
    assert.equal((await admin("SELECT count(*)::int AS n FROM orte.ort", DB)).rows[0].n, GUELTIG);
    writeFileSync(csv, FIXTURE);
    await importieren("chef");
  });

  db("ohne datenquelle: stand sagt false, Import 409 „keine Datenquelle eingestellt“", async () => {
    const k2 = await ladeKernel({ manifeste: [orte], tenant: { module: { orte: {} } }, env: {}, db: t.db, log: () => {} });
    const h2 = erstelleHost({ router: k2.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    const b2 = `http://127.0.0.1:${(await h2.starten(0)).port}`;
    try {
      const r = await fetch(`${b2}/api/orte/import`, { method: "POST", headers: als("chef") });
      assert.equal(r.status, 409);
      const j = await r.json();
      assert.equal(j.fehler.code, "konflikt");
      assert.match(j.fehler.nachricht, /keine Datenquelle eingestellt/);
      assert.equal((await (await fetch(`${b2}/api/orte/stand`, { headers: als("chef") })).json()).datenquelle, false);
      assert.equal((await (await fetch(`${b2}/api/orte/suche?q=Linz`)).json()).length, 1, "ohne laender: alle Länder");
    } finally { await h2.stoppen(); await k2.stoppen(); }
  });

  db("Suche: öffentlich, Mindestlänge, größte Stadt zuerst, ohne Koordinaten", async () => {
    assert.equal((await suche("Li")).status, 200);
    assert.equal((await suche("L")).status, 400);
    assert.equal((await suche(" L ")).status, 400, "getrimmt");
    assert.equal((await suche("x".repeat(101))).status, 400);
    const j = await (await suche("in")).json();
    assert.deepEqual(j.map((o: { name: string }) => o.name), ["Berlin", "Linz"]);
    assert.deepEqual(Object.keys(j[0]).sort(), ["id", "land", "name", "region"]);
    assert.equal(j[1].id, linz);
    assert.equal(j[1].region, "Oberösterreich");
    assert.doesNotMatch(JSON.stringify(j), /lat|lng|punkt|48\./);
  });

  db("Suche: % und _ sind Zeichen, land filtert, Paris liegt nicht in laender, höchstens 10", async () => {
    assert.deepEqual((await (await suche("t%")).json()).map((o: { name: string }) => o.name), ["Prozent%Stadt"]);
    assert.deepEqual((await (await suche("r_")).json()).map((o: { name: string }) => o.name), ["Ober_Dorf"]);
    assert.deepEqual((await (await suche("\\\\")).json()), []);
    assert.deepEqual((await (await suche("in", undefined, "Austria")).json()).map((o: { name: string }) => o.name), ["Linz"]);
    assert.deepEqual((await (await suche("Berlin", undefined, "Austria")).json()), []);
    assert.deepEqual((await (await suche("Paris")).json()), [], "ohne land gilt laender der Config");
    const viele = KOPF + Array.from({ length: 14 }, (_, i) => `Teststadt${String(i).padStart(2, "0")},Austria,,${100 + i},47.${String(i).padStart(2, "0")},10.0000,False`).join("\n") + "\n";
    writeFileSync(csv, viele);
    await importieren("chef");
    const j = await (await suche("Teststadt")).json();
    assert.equal(j.length, 10);
    assert.equal(j[0].name, "Teststadt13", "nach Einwohnern absteigend");
    writeFileSync(csv, FIXTURE);
    await importieren("chef");
  });

  db("Port im_umkreis: Linz 50 km mit gerasterter Entfernung, sortiert, max, lat/lng, unbekannte ID", async () => {
    const r = await umkreis({ punkt: { ortId: linz }, km: 50, max: 10 });
    assert.deepEqual(r.map((o: { name: string; entfernung: string }) => [o.name, o.entfernung]), [["Linz", "<5"], ["Enns", "<25"], ["Wels", "<50"]]);
    assert.ok(!r.some((o: { name: string }) => o.name === "Wien"));
    for (const o of r) assert.deepEqual(Object.keys(o).sort(), ["entfernung", "name", "ortId"]);
    assert.equal(r[0].ortId, linz);
    assert.equal((await umkreis({ punkt: { ortId: linz }, km: 50, max: 2 })).length, 2);
    const p = await umkreis({ punkt: { lat: 48.3069, lng: 14.2858 }, km: 5, max: 10 });
    assert.deepEqual(p.map((o: { name: string }) => o.name), ["Linz"]);
    assert.equal((await umkreis({ punkt: { lat: 48.3069, lng: 14.2858 }, km: 200, max: 10 })).find((o: { name: string }) => o.name === "Wien").entfernung, ">50");
    assert.deepEqual(await umkreis({ punkt: { ortId: 999999999 }, km: 50, max: 10 }), []);
  });

  db("Port im_umkreis: ungültige Eingabe → PortFehler", async () => {
    for (const e of [
      { punkt: { ortId: linz }, km: 0, max: 10 },
      { punkt: { ortId: linz }, km: 20001, max: 10 },
      { punkt: { ortId: linz }, km: 5, max: 0 },
      { punkt: { ortId: linz }, km: 5, max: 10001 },
      { punkt: { lat: 91, lng: 0 }, km: 5, max: 10 },
      { punkt: { ortId: linz }, km: 5, max: 10, extra: 1 },
      { punkt: { ortId: linz, lat: 1, lng: 1 }, km: 5, max: 10 },
    ]) await assert.rejects(umkreis(e), (x: unknown) => x instanceof PortFehler && /eingabe/.test((x as Error).message), JSON.stringify(e));
  });

  db("Migration bricht in einer DB ohne PostGIS mit klarer Meldung ab", async () => {
    const ohne = "orte_ohne_gis";
    await admin(`DROP DATABASE IF EXISTS ${ohne} WITH (FORCE)`);
    await admin(`CREATE DATABASE ${ohne}`);
    try {
      const sql = readFileSync(join(__dirname, "..", "sql", "001.sql"), "utf8");
      await assert.rejects(admin(sql, ohne), /Extension postgis fehlt/);
    } finally {
      await admin(`DROP DATABASE IF EXISTS ${ohne} WITH (FORCE)`);
    }
  });

  db("Modul-Rolle darf nicht löschen; Tabellen nur im Schema orte; FKs mit Index; smoke grün", async () => {
    await assert.rejects(admin("SET ROLE orte; DELETE FROM orte.ort", DB), /permission denied/);
    await assert.rejects(admin("SET ROLE orte; SELECT * FROM konto.nutzer", DB), /permission denied/);
    const tab = (await admin("SELECT table_name FROM information_schema.tables WHERE table_schema = 'orte' ORDER BY 1", DB)).rows.map((x) => x.table_name);
    assert.deepEqual(tab, ["ort"]);
    const c = new Client({ connectionString: new URL(`/${DB}`, TEST_PG).toString() });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["orte"]), []); } finally { await c.end(); }
    const bericht = await k.smoke();
    assert.equal(bericht.ok, true, JSON.stringify(bericht));
  });
});

describe("orte ohne Datenquelle", () => {
  test("Config strict: unbekanntes Feld bricht ab; ohne datenquelle zeigt stand false", () => {
    assert.throws(() => (orte.config as any).parse({ laender: ["Austria"], farbe: 1 }));
    assert.deepEqual((orte.config as any).parse({}), { laender: null, datenquelle: null });
  });
});
