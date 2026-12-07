import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import benachrichtigungen from "./index";

describe("benachrichtigungen ohne DB", () => {
  test("Manifest gültig, lädt ohne den Sender support (inaktives Modul stört nicht)", async () => {
    assert.deepEqual(pruefeManifest(benachrichtigungen), []);
    const k = await ladeKernel({ manifeste: [benachrichtigungen], tenant: { module: { benachrichtigungen: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "benachrichtigungen"));
    await k.stoppen();
  });
  test("Config mit unbekanntem Event → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [benachrichtigungen], tenant: { module: { benachrichtigungen: { events: ["chat.irgendwas"] } } }, log: () => {} }));
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_benachrichtigungen_test";

describe("benachrichtigungen gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  // Ersatz für support: sendet support.antwort wie das echte Modul (gleiches Schema).
  const support = defineModul({
    name: "support", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "support.antwort": z.object({ ticketId: z.uuid(), userId: z.uuid() }) } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "benachrichtigungen", "support"]);
    k = await ladeKernel({
      manifeste: [benachrichtigungen, support], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, benachrichtigungen: {}, support: {} } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const senden = (pfad: string, body: unknown, cookie?: string) => fetch(url + pfad, {
    method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  const holen = (pfad: string, cookie?: string) => fetch(url + pfad, { headers: cookie ? { cookie } : {} });
  async function konto(email: string): Promise<{ id: string; cookie: string }> {
    await senden("/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;
  const antwort = async (ticketId: string, userId: string) => {
    const s = k.module.find((m) => m.manifest.name === "support")!;
    await s.kontext.db!.tx(null, (c) => s.kontext.events.senden(c, "support.antwort", { ticketId, userId }));
    await k.queue!.verteilen();
  };
  const warte = async (bis: () => Promise<boolean>) => {
    for (let i = 0; i < 150 && !(await bis()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await bis(), "Zeitüberschreitung");
  };
  let anna: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  const T1 = "00000000-0000-4000-8000-000000000001";
  const T2 = "00000000-0000-4000-8000-000000000002";

  test("Event legt Benachrichtigung an; ungelesene zum selben Bezug werden zusammengeführt (idempotent)", async () => {
    anna = await konto("anna@example.at");
    ben = await konto("ben@example.at");
    await antwort(T1, anna.id);
    await warte(async () => await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen") === 1);
    await antwort(T1, anna.id);
    await antwort(T2, anna.id);
    await warte(async () => await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen") === 2);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE bezug = '" + T1 + "'"), 1);
  });

  test("lesen nur eigene, 401 ohne Sitzung; gelesen markieren, fremde IDs ändern nichts; danach neue Zeile", async () => {
    assert.equal((await holen("/api/benachrichtigungen")).status, 401);
    const a = await (await holen("/api/benachrichtigungen", anna.cookie)).json();
    assert.equal(a.ungelesen, 2);
    assert.deepEqual(a.benachrichtigungen.map((b: { typ: string }) => b.typ), ["support.antwort", "support.antwort"]);
    assert.equal((await (await holen("/api/benachrichtigungen", ben.cookie)).json()).benachrichtigungen.length, 0);
    const id = a.benachrichtigungen.find((b: { bezug: string }) => b.bezug === T1).id;
    assert.deepEqual(await (await senden("/api/benachrichtigungen/gelesen", { ids: [id] }, ben.cookie)).json(), { gelesen: 0 });
    assert.deepEqual(await (await senden("/api/benachrichtigungen/gelesen", { ids: [id] }, anna.cookie)).json(), { gelesen: 1 });
    assert.equal((await (await holen("/api/benachrichtigungen?ungelesen=1", anna.cookie)).json()).benachrichtigungen.length, 1);
    await antwort(T1, anna.id);
    await warte(async () => await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen") === 3);
    assert.deepEqual(await (await senden("/api/benachrichtigungen/gelesen", {}, anna.cookie)).json(), { gelesen: 2 });
  });

  test("Config ohne support.antwort: Event wird ignoriert", async () => {
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    await m.manifest.events!.hoert!["support.antwort"]!({ ticketId: T2, userId: ben.id }, { ...m.kontext, config: { events: [] } } as never);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${ben.id}'`), 0);
  });

  test("Export, Aufräum-Job, Löschen, konto.geloescht, Smoke, FK-Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    assert.equal(((await m.manifest.export!(anna.id, m.kontext)) as { benachrichtigungen: unknown[] }).benachrichtigungen.length, 3);
    await admin(`UPDATE benachrichtigungen.benachrichtigungen SET aktualisiert = now() - interval '91 days' WHERE bezug = '${T2}'`, DB);
    await m.manifest.jobs!["alte-loeschen"]!.handler({}, m.kontext);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen"), 2);
    await antwort(T1, ben.id);
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${ben.id}'`) === 1);
    await m.manifest.loeschen!(ben.id, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${ben.id}'`), 0);
    const konto = k.module.find((x) => x.manifest.name === "konto")!;
    await konto.manifest.loeschen!(anna.id, konto.kontext);
    await k.queue!.verteilen();
    await warte(async () => await zahl("SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen") === 0);
    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["benachrichtigungen"]), []); } finally { await c.end(); }
  });
});
