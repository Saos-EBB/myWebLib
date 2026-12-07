import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defineModul, pruefeManifest } from "./manifest";
import { ladeKernel, type Kernel } from "./kernel";
import { erstelleHost, type Host } from "./http/host";
import { admin, testDb, TEST_PG, type TestDb } from "./testdb";

const skip = !TEST_PG && "KERNEL_TEST_PG fehlt";

const config = z.object({
  titel: z.string().trim().min(1).default("Shop"),
  proSeite: z.number().int().min(1).max(100).default(20),
  zahlungsAnbieter: z.enum(["fake", "stripe"]).default("fake"),
}).strict();
const shop = defineModul({
  name: "shop", version: "0.1.0", zweck: "Verkauft.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  config, laufzeit: ["titel", "proSeite"], daten: "keine", smoke: async () => {},
});

describe("Manifest: laufzeit", () => {
  test("nur Felder aus einem z.object-config", () => {
    assert.deepEqual(pruefeManifest(shop), []);
    assert.match(pruefeManifest({ ...shop, laufzeit: ["gibtsnicht"] }).join("\n"), /Feld 'gibtsnicht' steht nicht in config/);
    assert.match(pruefeManifest({ ...shop, config: z.string(), laufzeit: ["titel"] }).join("\n"), /braucht ein config-Schema/);
    assert.match(pruefeManifest({ ...shop, config: undefined }).join("\n"), /braucht ein config-Schema/);
  });

  test("ohne DB: lesen() = config aus tenant.json, keine Routen", async () => {
    const k = await ladeKernel({ manifeste: [shop], tenant: { module: { shop: { titel: "Laden" } } }, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "shop")!.kontext;
    assert.deepEqual(await ctx.einstellungen.lesen(), { titel: "Laden", proSeite: 20, zahlungsAnbieter: "fake" });
    assert.equal(k.router.routen.some((r) => r.pfad.startsWith("/api/kernel/einstellungen")), false);
  });
});

describe("Systemeinstellungen gegen Postgres (k09)", { skip }, () => {
  const DB = "kernel_einstellungen_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const owner = randomUUID();
  let rechte = new Set<string>(["kernel.admin"]);

  before(async () => {
    t = await testDb(DB, ["shop"]);
    k = await ladeKernel({ manifeste: [shop], db: t.db, queue: false, log: () => {}, tenant: { module: { shop: { titel: "Laden", zahlungsAnbieter: "stripe" } } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => ({ id: owner, rechte }) });
    url = `http://127.0.0.1:${(await host.starten(0)).port}/api/kernel/einstellungen`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const req = (methode: string, pfad: string, body?: unknown) => fetch(url + pfad, {
    method: methode, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = () => k.module.find((m) => m.manifest.name === "shop")!.kontext;

  test("Liste nur der Whitelist mit Wert, Herkunft und Schema; ohne kernel.admin 403", async () => {
    const l = await (await req("GET", "")).json();
    assert.deepEqual(l.module.map((m: any) => m.modul), ["shop"], "konto/dsgvo haben keine laufzeit-Felder");
    assert.deepEqual(l.module[0].felder.map((f: any) => [f.feld, f.wert, f.ueberschrieben]), [["titel", "Laden", false], ["proSeite", 20, false]]);
    assert.equal(l.module[0].felder[1].schema.type, "integer");
    rechte = new Set();
    try {
      assert.equal((await req("GET", "")).status, 403);
      assert.equal((await req("PUT", "/shop", { werte: { titel: "x" } })).status, 403);
    } finally {
      rechte = new Set(["kernel.admin"]);
    }
  });

  test("Feld außerhalb der Whitelist → 400, nichts gespeichert", async () => {
    for (const werte of [{ zahlungsAnbieter: "fake" }, { titel: "Neu", zahlungsAnbieter: "fake" }, { __proto__x: 1 }, { constructor: 1 }]) {
      const r = await req("PUT", "/shop", { werte });
      assert.equal(r.status, 400, JSON.stringify(werte));
      assert.match((await r.json()).fehler.nachricht, /Nicht zur Laufzeit änderbar/);
    }
    assert.equal((await req("PUT", "/shop", { werte: {} })).status, 400);
    assert.equal((await req("PUT", "/gibtsnicht", { werte: { titel: "x" } })).status, 404);
    assert.equal((await req("PUT", "/konto", { werte: { registrierung: true } })).status, 404);
    assert.equal((await req("DELETE", "/shop/zahlungsAnbieter")).status, 400);
    assert.equal((await admin("SELECT count(*)::int AS n FROM kernel.einstellungen", DB)).rows[0].n, 0);
  });

  test("ungültiger Wert → 400 mit Pfad; gültiger wirkt sofort in ctx.einstellungen, ctx.config bleibt", async () => {
    const r = await req("PUT", "/shop", { werte: { proSeite: 500 } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).fehler.details[0].pfad, "proSeite");
    assert.equal((await req("PUT", "/shop", { werte: { titel: "  Neuer Laden ", proSeite: 50 }, grund: "Weihnachten" })).status, 204);
    assert.deepEqual(await ctx().einstellungen.lesen(), { titel: "Neuer Laden", proSeite: 50, zahlungsAnbieter: "stripe" });
    assert.deepEqual(ctx().config, { titel: "Laden", proSeite: 20, zahlungsAnbieter: "stripe" });
    const db = (await admin("SELECT feld, wert, geaendert_von FROM kernel.einstellungen ORDER BY feld", DB)).rows;
    assert.deepEqual(db, [{ feld: "proSeite", wert: 50, geaendert_von: owner }, { feld: "titel", wert: "Neuer Laden", geaendert_von: owner }]);
    const l = await (await req("GET", "")).json();
    assert.deepEqual(l.module[0].felder.map((f: any) => [f.wert, f.ueberschrieben]), [["Neuer Laden", true], [50, true]]);
  });

  test("Änderung und Zurücksetzen stehen im Audit; zurück auf tenant.json", async () => {
    assert.equal((await req("DELETE", "/shop/proSeite")).status, 204);
    assert.deepEqual(await ctx().einstellungen.lesen(), { titel: "Neuer Laden", proSeite: 20, zahlungsAnbieter: "stripe" });
    const a = (await admin("SELECT modul, akteur, aktion, ziel, grund, details FROM kernel.audit ORDER BY id", DB)).rows.filter((z) => z.aktion === "einstellung_geaendert");
    assert.deepEqual(a, [
      { modul: "mylib_kernel", akteur: owner, aktion: "einstellung_geaendert", ziel: "shop", grund: "Weihnachten",
        details: { titel: { alt: null, neu: "Neuer Laden" }, proSeite: { alt: null, neu: 50 } } },
      { modul: "mylib_kernel", akteur: owner, aktion: "einstellung_geaendert", ziel: "shop", grund: null, details: { proSeite: { alt: 50, neu: null } } },
    ]);
  });

  test("Wert passt nach Schema-Änderung nicht mehr → tenant.json gilt, Start läuft", async () => {
    await admin(`INSERT INTO kernel.einstellungen (modul, feld, wert) VALUES ('shop', 'proSeite', '"kaputt"') ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert`, DB);
    const logs: string[] = [];
    const k2 = await ladeKernel({ manifeste: [shop], db: t.db, queue: false, log: (_s, n) => { logs.push(n); }, tenant: { module: { shop: { titel: "Laden" } } } });
    try {
      const c2 = k2.module.find((m) => m.manifest.name === "shop")!.kontext;
      assert.deepEqual(await c2.einstellungen.lesen(), { titel: "Laden", proSeite: 20, zahlungsAnbieter: "fake" });
      assert.ok(logs.some((l) => /passen nicht mehr/.test(l)));
    } finally {
      await k2.stoppen();
    }
  });
});
