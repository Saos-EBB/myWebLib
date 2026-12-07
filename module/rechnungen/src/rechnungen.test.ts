import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import rechnungen, { erstelleRechnung, rechnePositionen, type RechnungenConfig } from "./index";

const CONFIG = { firma: { name: "Muster GmbH", adresse: "Hauptplatz 1, 1010 Wien" } };

describe("rechnungen ohne DB", () => {
  test("Manifest gültig; ohne Firmenangaben startet der Kernel nicht", async () => {
    assert.deepEqual(pruefeManifest(rechnungen), []);
    await assert.rejects(ladeKernel({ manifeste: [rechnungen], tenant: { module: { rechnungen: {} } }, log: () => {} }), /firma/);
    const k = await ladeKernel({ manifeste: [rechnungen], tenant: { module: { rechnungen: CONFIG } }, log: () => {} });
    const c = k.module.find((m) => m.manifest.name === "rechnungen")!.kontext.config as RechnungenConfig;
    assert.deepEqual([c.nummernPrefix, c.zahlungszielTage, c.waehrung], ["RE-", 14, "EUR"]);
    await k.stoppen();
  });

  test("Steuer aus Brutto je Zeile, gerundet; Summen passen", () => {
    const r = rechnePositionen([
      { bezeichnung: "Buch", menge: 3, einzelBruttoCent: 1099, steuersatz: 10 },
      { bezeichnung: "Tasse", menge: 1, einzelBruttoCent: 1200, steuersatz: 20 },
      { bezeichnung: "Gutschein", menge: 1, einzelBruttoCent: 500, steuersatz: 0 },
    ]);
    assert.deepEqual(r.zeilen.map((z) => [z.bruttoCent, z.steuerCent]), [[3297, 300], [1200, 200], [500, 0]]);
    assert.deepEqual([r.bruttoCent, r.steuerCent, r.nettoCent], [4997, 500, 4497]);
  });

  test("Strukturtest: importiert kein anderes Modul", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_rechnungen_test";
const NUTZER = "00000000-0000-4000-8000-00000000c001";

describe("rechnungen gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let ctx: ModulKontext<RechnungenConfig>;
  const eingabe = (quelleId: string, userId: string | null = null) => ({
    quelle: "bestellung", quelleId, userId, empfaenger: { name: "Anna Muster", adresse: "Gasse 2, 8010 Graz", email: "anna@example.at" },
    positionen: [{ bezeichnung: "Buch", menge: 1, einzelBruttoCent: 2000, steuersatz: 10 }], datum: "2026-12-07",
  });

  const erstellt: any[] = [];
  // Sendet bestellung.bezahlt wie das spätere Modul bestellung; hört rechnungen.erstellt.
  const bestellung = defineModul({
    name: "bestellung", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "bestellung.bezahlt": z.any() }, hoert: { "rechnungen.erstellt": async (d) => { erstellt.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["rechnungen", "bestellung"]);
    k = await ladeKernel({ manifeste: [rechnungen, bestellung], log: () => {}, db: t.db, tenant: { module: { rechnungen: CONFIG, bestellung: {} } } });
    ctx = k.module.find((m) => m.manifest.name === "rechnungen")!.kontext as ModulKontext<RechnungenConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const r = req.headers["x-test-recht"];
      return typeof r === "string" ? { id: NUTZER, rechte: new Set(r ? [r] : []) } : null;
    } });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("bestellung.bezahlt erzeugt genau eine Rechnung, auch doppelt zugestellt; rechnungen.erstellt einmal", async () => {
    const b = k.module.find((m) => m.manifest.name === "bestellung")!.kontext;
    const snapshot = { bestellungId: "BS-77", userId: null, datum: "2026-12-07", empfaenger: { name: "Gast", adresse: "Weg 3, 4020 Linz" },
      positionen: [{ bezeichnung: "Tasse", menge: 2, einzelBruttoCent: 1200, steuersatz: 20 }, { bezeichnung: "Versand", menge: 1, einzelBruttoCent: 490, steuersatz: 20 }] };
    for (let i = 0; i < 2; i++) await b.db!.tx(null, (c) => b.events.senden(c, "bestellung.bezahlt", snapshot));
    const warte = async (bis: () => boolean) => {
      await k.queue!.verteilen();
      for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
      assert.ok(bis(), "Zeitüberschreitung");
    };
    await warte(() => erstellt.some((e) => e.quelleId === "BS-77"));
    await new Promise((r) => setTimeout(r, 1500));
    await k.queue!.verteilen();
    await new Promise((r) => setTimeout(r, 500));
    const r = await admin("SELECT brutto_cent, steuer_cent, empfaenger->>'name' AS name FROM rechnungen.rechnungen WHERE quelle = 'bestellung' AND quelle_id = 'BS-77'", DB);
    assert.deepEqual(r.rows, [{ brutto_cent: 2890, steuer_cent: 482, name: "Gast" }]);
    assert.equal(erstellt.filter((e) => e.quelleId === "BS-77").length, 1);
  });

  test("Nummer, Fälligkeit, Summen; gleiche Quelle = dieselbe Rechnung", async () => {
    const a = await erstelleRechnung(ctx, eingabe("B-1", NUTZER));
    assert.equal(a.nummer, "RE-2026-00002");
    assert.deepEqual([a.bruttoCent, a.steuerCent, a.nettoCent, a.neu], [2000, 182, 1818, true]);
    const b = await erstelleRechnung(ctx, eingabe("B-1", NUTZER));
    assert.deepEqual([b.id, b.neu], [a.id, false]);
    const r = await admin(`SELECT datum::text, faellig::text, waehrung FROM rechnungen.rechnungen WHERE id = '${a.id}'`, DB);
    assert.deepEqual(r.rows[0], { datum: "2026-12-07", faellig: "2026-12-21", waehrung: "EUR" });
    const n = await erstelleRechnung(ctx, { ...eingabe("B-0"), datum: "2027-01-02" });
    assert.equal(n.nummer, "RE-2027-00001", "neues Jahr beginnt bei 1");
  });

  test("100 parallele Rechnungen: Nummern ohne Lücke und ohne Doppel; gleiche Quelle parallel = eine", async () => {
    const rs = await Promise.all(Array.from({ length: 100 }, (_, i) => erstelleRechnung(ctx, eingabe(`P-${i}`))));
    const nummern = rs.map((r) => Number(r.nummer.slice(-5))).sort((x, y) => x - y);
    assert.deepEqual(nummern, Array.from({ length: 100 }, (_, i) => i + 3));
    const gleich = await Promise.all(Array.from({ length: 10 }, () => erstelleRechnung(ctx, eingabe("G-1"))));
    assert.equal(new Set(gleich.map((g) => g.id)).size, 1);
    assert.equal(gleich.filter((g) => g.neu).length, 1);
  });

  test("Rollback: abgebrochene Rechnung verbraucht keine Nummer", async () => {
    await assert.rejects(ctx.db!.tx(null, async (c) => {
      await erstelleRechnung(ctx, eingabe("R-1"), c);
      throw new Error("Abbruch");
    }), /Abbruch/);
    const r = await erstelleRechnung(ctx, eingabe("R-2"));
    assert.equal(r.nummer, "RE-2026-00104");
  });

  test("UPDATE/DELETE/TRUNCATE auf rechnungen schlägt fehl, auch für den Eigentümer", async () => {
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("UPDATE rechnungen SET brutto_cent = 1")), /permission denied/);
    await assert.rejects(admin("UPDATE rechnungen.rechnungen SET waehrung = 'USD'", DB), /unveränderlich/);
    await assert.rejects(admin("DELETE FROM rechnungen.rechnungen", DB), /unveränderlich/);
    await assert.rejects(admin("TRUNCATE rechnungen.rechnungen CASCADE", DB), /unveränderlich/);
  });

  test("Liste mit Recht, blättern; loeschen sperrt nur (Name weg aus der Liste), export liefert die Rechnungen", async () => {
    assert.equal((await fetch(url + "/api/rechnungen")).status, 401);
    assert.equal((await fetch(url + "/api/rechnungen", { headers: { "x-test-recht": "" } })).status, 403);
    const get = (q = "") => fetch(url + "/api/rechnungen" + q, { headers: { "x-test-recht": "rechnungen.lesen" } }).then((r) => r.json());
    const s1 = await get("?limit=2");
    assert.equal(s1.rechnungen.length, 2);
    const s2 = await get(`?limit=2&vor=${s1.weiter}`);
    assert.ok(s2.rechnungen[0].nummer < s1.rechnungen[1].nummer);
    const vorher = await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen", DB);
    await rechnungen.loeschen!(NUTZER, ctx);
    await rechnungen.loeschen!(NUTZER, ctx);
    const nachher = await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen", DB);
    assert.equal(nachher.rows[0].n, vorher.rows[0].n, "nichts gelöscht");
    const alle = await get("?limit=200");
    const b1 = alle.rechnungen.find((r: any) => r.nummer === "RE-2026-00002");
    assert.deepEqual([b1.gesperrt, b1.name], [true, null]);
    const ex = (await rechnungen.export!(NUTZER, ctx)) as { rechnungen: any[] };
    assert.deepEqual(ex.rechnungen.map((r) => r.nummer), ["RE-2026-00002"]);
    const sm = await k.smoke();
    assert.ok(sm.ok, JSON.stringify(sm));
  });
});
