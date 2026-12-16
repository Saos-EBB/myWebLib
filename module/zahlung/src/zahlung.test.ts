import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import zahlung, { erstatte, starteZahlung, type ZahlungConfig } from "./index";

// Die Testkasse (Anbieter fake) läuft nur mit NODE_ENV development oder test.
process.env.NODE_ENV = "test";

describe("zahlung ohne DB", () => {
  test("Manifest gültig, lädt mit Anbieter fake", async () => {
    assert.deepEqual(pruefeManifest(zahlung), []);
    const k = await ladeKernel({ manifeste: [zahlung], tenant: { module: { zahlung: { anbieter: "fake" } } }, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "zahlung")!.kontext;
    assert.deepEqual(ctx.config, { anbieter: "fake", waehrung: "EUR", abos: {} });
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
  const erstattet: unknown[] = [];
  const aboGeaendert: any[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Zahlungs-Events.", braucht: ["zahlung"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "zahlung.eingegangen": async (d) => { eingegangen.push(d); },
      "zahlung.fehlgeschlagen": async (d) => { fehlgeschlagen.push(d); },
      "zahlung.erstattet": async (d) => { erstattet.push(d); },
      "zahlung.abo_geaendert": async (d) => { aboGeaendert.push(d); },
    } },
  });
  // Sendet reklamation.erstattung_angefordert wie das spätere Modul reklamation.
  const reklamation = defineModul({
    name: "reklamation", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "reklamation.erstattung_angefordert": z.any() } },
  });
  // Nutzer des Ports `zahlung.starten`, wie das spätere Modul bestellung (nur über ctx.ports, kein Import).
  const portnutzer = defineModul({
    name: "portnutzer", version: "0.1.0", zweck: "Ruft den Port zahlung.starten.", braucht: ["zahlung"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  });
  const ADMIN = "00000000-0000-4000-8000-00000000a001";

  before(async () => {
    t = await testDb(DB, ["konto", "zahlung", "hoerer", "reklamation", "portnutzer"]);
    k = await ladeKernel({ manifeste: [zahlung, hoerer, reklamation, portnutzer], log: () => {}, db: t.db, tenant: { module: { zahlung: { anbieter: "fake", abos: { basis: {}, pro: {} } }, hoerer: {}, reklamation: {}, portnutzer: {} } } });
    ctx = k.module.find((m) => m.manifest.name === "zahlung")!.kontext as ModulKontext<ZahlungConfig>;
    // Test-Anmeldung: Header x-test-recht gibt dem Nutzer ADMIN genau dieses Recht.
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const r = req.headers["x-test-recht"];
      return typeof r === "string" ? { id: ADMIN, rechte: new Set(r ? [r] : []) } : null;
    } });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (pfad: string, body?: unknown, recht?: string) => fetch(url + pfad, {
    method: "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(recht === undefined ? {} : { "x-test-recht": recht }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const bezahlt = async (referenz: string, betragCent: number) => {
    const { id } = await starteZahlung(ctx, { betragCent, referenz });
    assert.equal((await post(`/api/zahlung/fake/${id}/bezahlen`)).status, 200);
    return id;
  };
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

  test("Port zahlung.starten: wie starteZahlung, fremde Währung und ungültige Eingaben werden abgelehnt", async () => {
    const nutzer = k.module.find((m) => m.manifest.name === "portnutzer")!.kontext;
    const starten = nutzer.ports.zahlung!.starten!;
    const a = (await starten({ betragCent: 1234, waehrung: "EUR", referenz: "bestellung:P-1" })) as { id: string; url: string };
    const b = (await starten({ betragCent: 1234, waehrung: "EUR", referenz: "bestellung:P-1" })) as { id: string; url: string };
    assert.equal(a.id, b.id);
    assert.equal(a.url, `/zahlung/fake/${a.id}`);
    await assert.rejects(starten({ betragCent: 1234, waehrung: "USD", referenz: "bestellung:P-2" }), (e: any) => e.code === "zahlung.waehrung");
    await assert.rejects(starten({ betragCent: 0, waehrung: "EUR", referenz: "bestellung:P-3" }), /ungültig/);
    await assert.rejects(starten({ betragCent: 100, waehrung: "EUR", referenz: "x", extra: 1 }), /ungültig/);
    assert.equal((await admin("SELECT 1 FROM zahlung.zahlungen WHERE referenz IN ('bestellung:P-2', 'bestellung:P-3')", DB)).rowCount, 0);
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

  test("Erstatten per Route: Recht nötig, Teilbetrag, Rest, mehr als Rest → 400, gleicher Schlüssel = eine Erstattung", async () => {
    const id = await bezahlt("E-1", 1000);
    assert.equal((await post(`/api/zahlung/${id}/erstatten`, { grund: "Kulanz" })).status, 401);
    assert.equal((await post(`/api/zahlung/${id}/erstatten`, { grund: "Kulanz" }, "")).status, 403);
    const a = await post(`/api/zahlung/${id}/erstatten`, { betragCent: 300, grund: "Kulanz", schluessel: "k1" }, "zahlung.erstatten");
    assert.equal(a.status, 200);
    const ja = await a.json();
    assert.equal(ja.status, "erledigt");
    const nochmal = await (await post(`/api/zahlung/${id}/erstatten`, { betragCent: 300, grund: "Kulanz", schluessel: "k1" }, "zahlung.erstatten")).json();
    assert.equal(nochmal.id, ja.id);
    assert.equal((await post(`/api/zahlung/${id}/erstatten`, { betragCent: 701, grund: "zu viel" }, "zahlung.erstatten")).status, 400);
    const rest = await (await post(`/api/zahlung/${id}/erstatten`, { grund: "Rest" }, "zahlung.erstatten")).json();
    assert.equal(rest.betragCent, 700);
    assert.equal((await post(`/api/zahlung/${id}/erstatten`, { grund: "nichts mehr" }, "zahlung.erstatten")).status, 400);
    assert.equal((await post(`/api/zahlung/${id}/erstatten`, { grund: "x" }, "zahlung.erstatten")).status, 400, "Grund zu kurz");
    await warte(() => erstattet.length >= 2);
    assert.deepEqual(erstattet.map((e: any) => [e.zahlungId, e.betragCent, e.quelle]), [[id, 300, "admin"], [id, 700, "admin"]]);
    const audit = await admin(`SELECT aktion, akteur, ziel, grund FROM kernel.audit WHERE modul = 'zahlung' AND ziel = '${id}' ORDER BY zeit, aktion`, DB);
    assert.deepEqual(audit.rows.map((r) => [r.aktion, r.akteur, r.grund]), [
      ["erstattung_angelegt", ADMIN, "Kulanz"], ["erstattet", ADMIN, "Kulanz"], ["erstattung_angelegt", ADMIN, "Rest"], ["erstattet", ADMIN, "Rest"],
    ]);
  });

  test("Erstatten: offene Zahlung → 400, unbekannt → 404; zwei gleichzeitige erstatten zusammen nicht mehr als den Betrag", async () => {
    const { id: offen } = await starteZahlung(ctx, { betragCent: 500, referenz: "E-2" });
    assert.equal((await post(`/api/zahlung/${offen}/erstatten`, { grund: "Kulanz" }, "zahlung.erstatten")).status, 400);
    assert.equal((await post("/api/zahlung/00000000-0000-4000-8000-000000000000/erstatten", { grund: "Kulanz" }, "zahlung.erstatten")).status, 404);
    const id = await bezahlt("E-3", 1000);
    const r = await Promise.allSettled([1, 2, 3].map((i) => erstatte(ctx, null, id, { betragCent: 600, grund: "gleichzeitig", schluessel: `g${i}`, quelle: "admin" })));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    // Gleicher Schlüssel gleichzeitig: dieselbe Erstattung, kein Fehler.
    const id2 = await bezahlt("E-3b", 1000);
    const g = await Promise.all([1, 2, 3].map(() => erstatte(ctx, null, id2, { betragCent: 100, grund: "doppelt", schluessel: "gleich", quelle: "admin" })));
    assert.equal(new Set(g.map((x) => x.id)).size, 1);
    const summe = await admin(`SELECT sum(betrag_cent)::int AS s FROM zahlung.erstattungen WHERE zahlung_id = '${id}'`, DB);
    assert.equal(summe.rows[0].s, 600);
  });

  test("reklamation.erstattung_angefordert: erstattet einmal, auch wenn das Event doppelt kommt", async () => {
    const id = await bezahlt("E-4", 2000);
    const vorher = erstattet.length;
    const r = k.module.find((m) => m.manifest.name === "reklamation")!.kontext;
    for (let i = 0; i < 2; i++) {
      await r.db!.tx(null, (c) => r.events.senden(c, "reklamation.erstattung_angefordert", { referenz: "E-4", betragCent: 500, grund: "Mangel", schluessel: "fall-7" }));
    }
    await warte(() => erstattet.some((x: any) => x.zahlungId === id));
    await new Promise((x) => setTimeout(x, 1500));
    await k.queue!.verteilen();
    await new Promise((x) => setTimeout(x, 500));
    const e = (erstattet.slice(vorher) as any[]).filter((x) => x.zahlungId === id);
    assert.equal(e.length, 1);
    assert.deepEqual([e[0].zahlungId, e[0].betragCent, e[0].quelle, e[0].schluessel], [id, 500, "reklamation", "reklamation-fall-7"]);
  });

  test("Abo mit fake: starten, gleiche URL beim zweiten Start, bezahlen, kündigen, Liste nur eigene", async () => {
    const get = (pfad: string, recht?: string) => fetch(url + pfad, { headers: recht === undefined ? {} : { "x-test-recht": recht } });
    assert.equal((await post("/api/zahlung/abos", { plan: "basis" })).status, 401);
    assert.equal((await post("/api/zahlung/abos", { plan: "gold" }, "")).status, 400);
    const a = await (await post("/api/zahlung/abos", { plan: "basis" }, "")).json();
    assert.equal(a.url, `/zahlung/fake/abo/${a.id}`);
    assert.deepEqual(await (await post("/api/zahlung/abos", { plan: "basis" }, "")).json(), a);
    const bezahlt = await (await post(`/api/zahlung/fake/abo/${a.id}/bezahlen`)).json();
    assert.equal(bezahlt.status, "aktiv");
    assert.ok(Date.parse(bezahlt.aktivBis) > Date.now() + 29 * 86_400_000);
    assert.equal((await post("/api/zahlung/abos", { plan: "basis" }, "")).status, 400, "läuft schon");
    const liste = await (await get("/api/zahlung/abos", "")).json();
    assert.deepEqual(liste.plaene, ["basis", "pro"]);
    assert.deepEqual(liste.abos.map((x: any) => [x.id, x.status, x.url]), [[a.id, "aktiv", null]]);
    assert.equal((await get("/api/zahlung/abos")).status, 401);
    const k1 = await (await post(`/api/zahlung/abos/${a.id}/kuendigen`, undefined, "")).json();
    assert.equal(k1.kuendigt, true);
    assert.equal((await post(`/api/zahlung/abos/${a.id}/kuendigen`, undefined, "")).status, 200, "zweimal kündigen ändert nichts");
    assert.equal((await post("/api/zahlung/abos/00000000-0000-4000-8000-000000000000/kuendigen", undefined, "")).status, 404);
    await warte(() => aboGeaendert.filter((e) => e.aboId === a.id).length >= 2);
    await new Promise((x) => setTimeout(x, 500));
    await k.queue!.verteilen();
    assert.deepEqual(aboGeaendert.filter((e) => e.aboId === a.id).map((e) => [e.userId, e.plan, e.status, e.kuendigt]), [[ADMIN, "basis", "aktiv", false], [ADMIN, "basis", "aktiv", true]]);
  });

  test("DSGVO: export liefert die Abos, loeschen beendet laufende und entfernt user_id, zweimal geht", async () => {
    const pro = await (await post("/api/zahlung/abos", { plan: "pro" }, "")).json();
    await post(`/api/zahlung/fake/abo/${pro.id}/bezahlen`);
    const ex = (await zahlung.export!(ADMIN, ctx)) as { abos: any[] };
    assert.deepEqual(ex.abos.map((x) => x.plan).sort(), ["basis", "pro"]);
    await zahlung.loeschen!(ADMIN, ctx);
    await zahlung.loeschen!(ADMIN, ctx);
    const r = await admin("SELECT user_id, status FROM zahlung.abos", DB);
    assert.ok(r.rows.length >= 2 && r.rows.every((x) => x.user_id === null && x.status === "beendet"), JSON.stringify(r.rows));
    assert.deepEqual(((await zahlung.export!(ADMIN, ctx)) as { abos: unknown[] }).abos, []);
    await warte(() => aboGeaendert.some((e) => e.aboId === pro.id && e.status === "beendet"));
    assert.equal(aboGeaendert.find((e) => e.aboId === pro.id && e.status === "beendet").userId, null);
  });
});
