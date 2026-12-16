import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { defineModul, erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import guthaben, { abbuchen, buche, GuthabenFehler, stand, type GuthabenConfig } from "./index";

describe("guthaben ohne DB", () => {
  test("Manifest gültig, Standard-Config", async () => {
    assert.deepEqual(pruefeManifest(guthaben), []);
    const k = await ladeKernel({ manifeste: [guthaben], tenant: { module: { guthaben: {} } }, log: () => {} });
    const c = k.module.find((m) => m.manifest.name === "guthaben")!.kontext.config as GuthabenConfig;
    assert.deepEqual([c.einheit, c.centJeEinheit], ["Coins", 1]);
    await k.stoppen();
  });

  test("Strukturtest: importiert kein anderes Modul", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_guthaben_test";
const ANNA = "00000000-0000-4000-8000-00000000a001";
const BEN = "00000000-0000-4000-8000-00000000b002";
const ADMIN = "00000000-0000-4000-8000-00000000c003";

describe("guthaben gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let ctx: ModulKontext<GuthabenConfig>;
  const gebucht: any[] = [];
  const hoerer = defineModul({
    name: "spiele", version: "0.1.0", zweck: "Test-Hörer.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "guthaben.gebucht": async (d) => { gebucht.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["guthaben", "spiele"]);
    k = await ladeKernel({ manifeste: [guthaben, hoerer], log: () => {}, db: t.db, tenant: { module: { guthaben: {}, spiele: {} } } });
    ctx = k.module.find((m) => m.manifest.name === "guthaben")!.kontext as ModulKontext<GuthabenConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const id = req.headers["x-test-nutzer"];
      const r = req.headers["x-test-recht"];
      return typeof id === "string" ? { id, rechte: new Set(typeof r === "string" && r ? [r] : []) } : null;
    } });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("gutschreiben, abbuchen, Stand; gleiche Referenz = eine Buchung; andere Daten zur Referenz → Fehler", async () => {
    const a = await buche(ctx, { userId: ANNA, betrag: 100, art: "gutschrift", referenz: "g-1" });
    assert.deepEqual([a.stand, a.neu], [100, true]);
    const b = await buche(ctx, { userId: ANNA, betrag: 100, art: "gutschrift", referenz: "g-1" });
    assert.deepEqual([b.buchungId, b.stand, b.neu], [a.buchungId, 100, false]);
    await assert.rejects(buche(ctx, { userId: BEN, betrag: 100, art: "gutschrift", referenz: "g-1" }), (e: any) => e instanceof GuthabenFehler && e.code === "referenz_belegt");
    const c = await abbuchen(ctx, ANNA, 30, "spiel-1");
    assert.deepEqual([c.betrag, c.stand], [-30, 70]);
    assert.equal(await stand(ctx, ANNA), 70);
    assert.equal(await stand(ctx, BEN), 0);
    await assert.rejects(abbuchen(ctx, ANNA, 0, "x"), /positive/);
    await assert.rejects(buche(ctx, { userId: ANNA, betrag: 0, art: "gutschrift", referenz: "null" }), /nicht 0/);
  });

  test("Event guthaben.gebucht je neuer Buchung", async () => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !gebucht.some((e) => e.referenz === "spiel-1"); i++) await new Promise((r) => setTimeout(r, 100));
    const e = gebucht.filter((x) => x.referenz === "g-1");
    assert.equal(e.length, 1);
    assert.deepEqual({ ...e[0], buchungId: "-" }, { buchungId: "-", userId: ANNA, betrag: 100, stand: 100, art: "gutschrift", referenz: "g-1" });
    assert.equal(gebucht.filter((x) => x.referenz === "spiel-1").length, 1);
  });

  test("nie negativ: zu viel abbuchen wirft und bucht nichts; ohne Konto nichts abbuchbar", async () => {
    await assert.rejects(abbuchen(ctx, ANNA, 71, "spiel-2"), (e: any) => e instanceof GuthabenFehler && e.code === "nicht_genug");
    await assert.rejects(abbuchen(ctx, BEN, 1, "spiel-3"), (e: any) => e.code === "nicht_genug");
    assert.equal(await stand(ctx, ANNA), 70);
    const r = await admin("SELECT count(*)::int AS n FROM guthaben.buchungen WHERE referenz IN ('spiel-2', 'spiel-3')", DB);
    assert.equal(r.rows[0].n, 0);
  });

  test("Ports abbuchen/gutschreiben: Ergebnis statt Exception, gleiche Referenz = eine Buchung", async () => {
    const ports = guthaben.ports!;
    const ruf = async (name: string, ein: unknown) => {
      const e = ports[name]!.ein.parse(ein);
      return ports[name]!.aus.parse(await ports[name]!.fn(e, ctx));
    };
    const P = "00000000-0000-4000-8000-00000000d004";
    assert.deepEqual(await ruf("abbuchen", { userId: P, betrag: 5, referenz: "spiele:t:1" }), { ok: false, fehler: "nicht_genug" });
    const g = await ruf("gutschreiben", { userId: P, betrag: 50, referenz: "spiele:t:2", grund: "Test" }) as any;
    assert.deepEqual([g.ok, g.stand, g.neu], [true, 50, true]);
    const a1 = await ruf("abbuchen", { userId: P, betrag: 20, referenz: "spiele:t:3" }) as any;
    const a2 = await ruf("abbuchen", { userId: P, betrag: 20, referenz: "spiele:t:3" }) as any;
    assert.deepEqual([a1.ok, a1.stand, a1.neu, a2.ok, a2.stand, a2.neu, a2.buchungId], [true, 30, true, true, 30, false, a1.buchungId]);
    assert.deepEqual(await ruf("abbuchen", { userId: ANNA, betrag: 20, referenz: "spiele:t:3" }), { ok: false, fehler: "referenz_belegt" });
    assert.equal(await stand(ctx, P), 30);
    const n = await admin(`SELECT count(*)::int AS n FROM guthaben.buchungen WHERE referenz LIKE 'spiele:t:%'`, DB);
    assert.equal(n.rows[0].n, 2);
    assert.throws(() => ports.abbuchen!.ein.parse({ userId: P, betrag: 0, referenz: "x" }));
    assert.throws(() => ports.abbuchen!.ein.parse({ userId: P, betrag: -3, referenz: "x" }));
    // gesperrte Person (Art. 17): keine Buchung mehr
    await guthaben.loeschen!(P, ctx as any);
    assert.deepEqual(await ruf("abbuchen", { userId: P, betrag: 1, referenz: "spiele:t:4" }), { ok: false, fehler: "gesperrt" });
    assert.deepEqual(await ruf("gutschreiben", { userId: P, betrag: 1, referenz: "spiele:t:5" }), { ok: false, fehler: "gesperrt" });
  });

  test("50 parallele Abbuchungen auf 20: genau 20 gelingen, Stand 0, Ledger stimmt", async () => {
    await buche(ctx, { userId: BEN, betrag: 20, art: "gutschrift", referenz: "b-start" });
    const rs = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => abbuchen(ctx, BEN, 1, `par-${i}`)));
    assert.equal(rs.filter((r) => r.status === "fulfilled").length, 20);
    assert.ok(rs.filter((r) => r.status === "rejected").every((r: any) => r.reason.code === "nicht_genug"));
    assert.equal(await stand(ctx, BEN), 0);
    const s = await admin(`SELECT sum(betrag)::int AS summe, min(stand)::int AS min FROM guthaben.buchungen WHERE user_id = '${BEN}'`, DB);
    assert.deepEqual(s.rows[0], { summe: 0, min: 0 });
    // gleiche Referenz parallel = eine Buchung
    const g = await Promise.all(Array.from({ length: 10 }, () => buche(ctx, { userId: BEN, betrag: 5, art: "gutschrift", referenz: "b-gleich" })));
    assert.equal(new Set(g.map((x) => x.buchungId)).size, 1);
    assert.equal(g.filter((x) => x.neu).length, 1);
    assert.equal(await stand(ctx, BEN), 5);
  });

  test("Rollback des Aufrufers: keine Buchung, Stand unverändert", async () => {
    await assert.rejects(ctx.db!.tx(null, async (c) => { await abbuchen(ctx, ANNA, 10, "rb-1", c); throw new Error("Abbruch"); }), /Abbruch/);
    assert.equal(await stand(ctx, ANNA), 70);
    const neu = await abbuchen(ctx, ANNA, 10, "rb-1");
    assert.deepEqual([neu.neu, neu.stand], [true, 60]);
  });

  test("UPDATE/DELETE/TRUNCATE auf buchungen schlägt fehl, auch für den Eigentümer; konten nicht löschbar", async () => {
    await assert.rejects(admin("UPDATE guthaben.buchungen SET betrag = 1000", DB), /unveränderlich/);
    await assert.rejects(admin("DELETE FROM guthaben.buchungen", DB), /unveränderlich/);
    await assert.rejects(admin("TRUNCATE guthaben.buchungen CASCADE", DB), /unveränderlich/);
    await assert.rejects(admin("DELETE FROM guthaben.konten", DB), /unveränderlich/);
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("UPDATE guthaben.buchungen SET grund = 'x'")), /unveränderlich|permission/);
  });

  test("Routen: eigener Stand nur angemeldet; Admin-Buchung mit Recht, Audit, Schlüssel gegen Doppelklick, nie negativ", async () => {
    const get = (id?: string) => fetch(url + "/api/guthaben", { headers: id ? { "x-test-nutzer": id } : {} });
    assert.equal((await get()).status, 401);
    const s = await (await get(ANNA)).json();
    assert.equal(s.stand, 60);
    assert.equal(s.einheit, "Coins");
    assert.deepEqual(s.buchungen.map((b: any) => b.betrag).sort((x: number, y: number) => x - y), [-30, -10, 100]);

    const post = (body: unknown, recht = "guthaben.buchen") =>
      fetch(url + "/api/guthaben/buchung", { method: "POST", headers: { "content-type": "application/json", "x-test-nutzer": ADMIN, "x-test-recht": recht }, body: JSON.stringify(body) });
    assert.equal((await post({ userId: ANNA, betrag: 5, grund: "Bonus" }, "")).status, 403);
    assert.equal((await post({ userId: ANNA, betrag: 5, grund: "" })).status, 400);
    const a = await post({ userId: ANNA, betrag: 40, grund: "Kulanz", schluessel: "k-1" });
    assert.equal(a.status, 200);
    assert.equal((await a.json()).stand, 100);
    const b = await (await post({ userId: ANNA, betrag: 40, grund: "Kulanz", schluessel: "k-1" })).json();
    assert.deepEqual([b.stand, b.neu], [100, false]);
    const zuviel = await post({ userId: ANNA, betrag: -101, grund: "Korrektur" });
    assert.equal(zuviel.status, 400);
    assert.match((await zuviel.json()).fehler.nachricht, /reicht nicht/);
    const au = await admin(`SELECT akteur, aktion, ziel, grund, (details->>'betrag')::int AS betrag FROM kernel.audit WHERE modul = 'guthaben'`, DB);
    assert.deepEqual(au.rows, [{ akteur: ADMIN, aktion: "gebucht", ziel: ANNA, grund: "Kulanz", betrag: 40 }]);
  });

  test("export liefert Stand und Buchungen; loeschen sperrt nur, wiederholbar", async () => {
    const e = await guthaben.export!(ANNA, ctx as any) as any;
    assert.equal(e.stand, 100);
    assert.equal(e.buchungen.length, 4);
    await guthaben.loeschen!(ANNA, ctx as any);
    await guthaben.loeschen!(ANNA, ctx as any);
    const r = await admin(`SELECT (SELECT count(*)::int FROM guthaben.buchungen WHERE user_id = '${ANNA}') AS b, (SELECT count(*)::int FROM guthaben.sperren WHERE user_id = '${ANNA}') AS s`, DB);
    assert.deepEqual(r.rows[0], { b: 4, s: 1 });
  });
});


