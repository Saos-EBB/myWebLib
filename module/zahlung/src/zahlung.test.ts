import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import zahlung, { starteZahlung, type ZahlungConfig } from "./index";

// Die Testkasse (Anbieter fake) läuft nur mit NODE_ENV development oder test.
process.env.NODE_ENV = "test";

describe("zahlung ohne DB", () => {
  test("Manifest gültig, lädt mit Anbieter fake", async () => {
    assert.deepEqual(pruefeManifest(zahlung), []);
    const k = await ladeKernel({ manifeste: [zahlung], tenant: { module: { zahlung: { anbieter: "fake" } } }, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "zahlung")!.kontext;
    assert.deepEqual(ctx.config, { anbieter: "fake", waehrung: "EUR" });
    await k.stoppen();
  });

  test("Anbieter fake startet nur mit NODE_ENV development oder test", async () => {
    const laden = () => ladeKernel({ manifeste: [zahlung], tenant: { module: { zahlung: { anbieter: "fake" } } }, log: () => {} });
    try {
      for (const wert of ["production", "", "staging", "Test", undefined]) {
        if (wert === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = wert;
        await assert.rejects(laden(), /Anbieter fake nur mit NODE_ENV=development oder test/, String(wert));
      }
      process.env.NODE_ENV = "development";
      await (await laden()).stoppen();
    } finally {
      process.env.NODE_ENV = "test";
    }
  });

  test("falsche Config: unbekannter Anbieter, kaputte Währung", async () => {
    await assert.rejects(ladeKernel({ manifeste: [zahlung], tenant: { module: { zahlung: { anbieter: "paypal" } } }, log: () => {} }));
    await assert.rejects(ladeKernel({ manifeste: [zahlung], tenant: { module: { zahlung: { anbieter: "fake", waehrung: "euro" } } }, log: () => {} }));
  });

  test("Strukturtest: importiert kein anderes Modul", async () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_zahlung_test";

describe("zahlung gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let ctx: ModulKontext<ZahlungConfig>;
  const eingegangen: unknown[] = [];
  const fehlgeschlagen: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Zahlungs-Events.", braucht: ["zahlung"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "zahlung.eingegangen": async (d) => { eingegangen.push(d); },
      "zahlung.fehlgeschlagen": async (d) => { fehlgeschlagen.push(d); },
    } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "zahlung", "hoerer"]);
    k = await ladeKernel({ manifeste: [zahlung, hoerer], log: () => {}, db: t.db, tenant: { module: { zahlung: { anbieter: "fake" }, hoerer: {} } } });
    ctx = k.module.find((m) => m.manifest.name === "zahlung")!.kontext as ModulKontext<ZahlungConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (pfad: string) => fetch(url + pfad, { method: "POST" });
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };

  test("Starten: gleiche Referenz = gleiche Zahlung, anderer Betrag = Fehler, ungültige Eingaben", async () => {
    const a = await starteZahlung(ctx, { betragCent: 1999, referenz: "B-1" });
    const b = await starteZahlung(ctx, { betragCent: 1999, referenz: "B-1" });
    assert.equal(a.id, b.id);
    assert.equal(a.url, `/zahlung/fake/${a.id}`);
    await assert.rejects(starteZahlung(ctx, { betragCent: 2000, referenz: "B-1" }), /anderem Betrag/);
    await assert.rejects(starteZahlung(ctx, { betragCent: 0, referenz: "B-2" }));
    await assert.rejects(starteZahlung(ctx, { betragCent: 1.5, referenz: "B-2" }));
    await assert.rejects(starteZahlung(ctx, { betragCent: 100, referenz: "" }));
    const z = await admin("SELECT referenz, betrag_cent, waehrung, anbieter, status FROM zahlung.zahlungen", DB);
    assert.deepEqual(z.rows, [{ referenz: "B-1", betrag_cent: 1999, waehrung: "EUR", anbieter: "fake", status: "offen" }]);
  });

  test("Testkasse bezahlen: Event zahlung.eingegangen genau einmal, danach Referenz gesperrt", async () => {
    const { id } = await starteZahlung(ctx, { betragCent: 500, referenz: "B-3" });
    const r1 = await post(`/api/zahlung/fake/${id}/bezahlen`);
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { status: "bezahlt" });
    const r2 = await post(`/api/zahlung/fake/${id}/bezahlen`);
    assert.deepEqual(await r2.json(), { status: "bezahlt" });
    // Ablehnen nach Bezahlen ändert nichts.
    assert.deepEqual(await (await post(`/api/zahlung/fake/${id}/ablehnen`)).json(), { status: "bezahlt" });
    await warte(() => eingegangen.length > 0);
    await new Promise((r) => setTimeout(r, 500));
    await k.queue!.verteilen();
    assert.deepEqual(eingegangen, [{ zahlungId: id, referenz: "B-3", betragCent: 500, waehrung: "EUR" }]);
    await assert.rejects(starteZahlung(ctx, { betragCent: 500, referenz: "B-3" }), /schon bezahlt/);
  });

  test("Testkasse ablehnen: Event zahlung.fehlgeschlagen, danach neue Zahlung mit gleicher Referenz", async () => {
    const { id } = await starteZahlung(ctx, { betragCent: 700, referenz: "B-4" });
    assert.deepEqual(await (await post(`/api/zahlung/fake/${id}/ablehnen`)).json(), { status: "fehlgeschlagen" });
    await warte(() => fehlgeschlagen.length > 0);
    assert.deepEqual(fehlgeschlagen, [{ zahlungId: id, referenz: "B-4" }]);
    const neu = await starteZahlung(ctx, { betragCent: 700, referenz: "B-4" });
    assert.notEqual(neu.id, id);
  });

  test("Testkasse: unbekannte oder kaputte ID → 404", async () => {
    assert.equal((await post("/api/zahlung/fake/00000000-0000-4000-8000-000000000000/bezahlen")).status, 404);
    assert.equal((await post("/api/zahlung/fake/kaputt/bezahlen")).status, 404);
  });

  test("Tabelle nur im eigenen Schema, Rolle zahlung darf nicht löschen, smoke grün", async () => {
    const s = await admin("SELECT table_schema, table_name FROM information_schema.tables WHERE table_name = 'zahlungen'", DB);
    assert.deepEqual(s.rows, [{ table_schema: "zahlung", table_name: "zahlungen" }]);
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("DELETE FROM zahlungen")), /permission denied/);
    const bericht = await k.smoke();
    assert.ok(bericht.ok, JSON.stringify(bericht));
  });
});
