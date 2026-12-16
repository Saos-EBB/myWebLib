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

/** Liest SSE-Blöcke aus einer fetch-Antwort (wie packages/kernel/src/echtzeit.test.ts). */
function leser(r: Response) {
  const rd = r.body!.getReader();
  let rest = "";
  const dec = new TextDecoder();
  return {
    async naechster(ms = 3000): Promise<string> {
      const ende = Date.now() + ms;
      for (;;) {
        const i = rest.indexOf("\n\n");
        if (i >= 0) { const b = rest.slice(0, i); rest = rest.slice(i + 2); return b; }
        if (Date.now() > ende) throw new Error("kein Block");
        const { value, done } = await Promise.race([rd.read(), new Promise<never>((_, n) => setTimeout(() => n(new Error("Timeout")), ende - Date.now()))]);
        if (done) return "<ende>";
        rest += dec.decode(value, { stream: true });
      }
    },
    zu: () => rd.cancel(),
  };
}
// Kernel-Format (k08/3): `data: {"event":"<modul>.<name>","daten":…}` ohne `event:`-Zeile.
const block = (b: string): { event?: string; daten?: any } => JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? "{}");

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
  // Ersatz für board: sendet board.antwort wie das echte Modul (gleiches Schema, kein Text im Event).
  const board = defineModul({
    name: "board", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "board.antwort": z.object({ beitragId: z.uuid(), antwortId: z.uuid(), von: z.uuid(), an: z.uuid() }) } },
  });

  // Ersatz für chat: sendet chat.nachricht_gesendet wie das echte Modul (gleiches Schema).
  const chat = defineModul({
    name: "chat", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "chat.nachricht_gesendet": z.object({ unterhaltungId: z.uuid(), nachrichtId: z.uuid(), absenderId: z.uuid(), empfaengerId: z.uuid() }) } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "benachrichtigungen", "support", "chat", "board"]);
    k = await ladeKernel({
      manifeste: [benachrichtigungen, support, chat, board], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, benachrichtigungen: {}, support: {}, chat: {}, board: {} } },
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

  test("live per SSE: nur an die betroffene Person, nach dem Commit; gelesen geht an die eigenen Tabs", async () => {
    const carl = await konto("carl@example.at");
    const c = leser(await holen("/api/kernel/echtzeit", carl.cookie));
    const b = leser(await holen("/api/kernel/echtzeit", ben.cookie));
    try {
      // Vorspann des Kanals (z. B. retry/Kommentar) überspringen, bis ein Event kommt.
      const naechstesEvent = async (l: ReturnType<typeof leser>) => { for (;;) { const x = block(await l.naechster()); if (x.event) return x; } };
      const T3 = "00000000-0000-4000-8000-000000000003";
      await antwort(T3, carl.id);
      const e = await naechstesEvent(c);
      assert.equal(e.event, "benachrichtigungen.neu");
      assert.equal(e.daten.benachrichtigung.bezug, T3);
      assert.equal(e.daten.ungelesen, 1);
      // Die Zeile ist schon committed, wenn das Event ankommt.
      assert.equal((await (await holen("/api/benachrichtigungen", carl.cookie)).json()).ungelesen, 1);
      await assert.rejects(naechstesEvent(b), /Timeout|kein Block/, "ben bekommt nichts");
      assert.deepEqual(await (await senden("/api/benachrichtigungen/gelesen", {}, carl.cookie)).json(), { gelesen: 1 });
      assert.deepEqual(await naechstesEvent(c), { event: "benachrichtigungen.gelesen", daten: { ungelesen: 0 } });
    } finally {
      await c.zu().catch(() => {});
      await b.zu().catch(() => {});
    }
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    await m.manifest.loeschen!(carl.id, m.kontext);
  });

  test("Config ohne support.antwort: Event wird ignoriert", async () => {
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    await m.manifest.events!.hoert!["support.antwort"]!({ ticketId: T2, userId: ben.id }, { ...m.kontext, config: { events: [] } } as never);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${ben.id}'`), 0);
  });

  test("chat.nachricht_gesendet: je Empfänger eine Zeile, Bezug Unterhaltung, zwei Nachrichten = eine ungelesene", async () => {
    const dora = await konto("dora@example.at");
    const U1 = "00000000-0000-4000-8000-0000000000a1";
    const U2 = "00000000-0000-4000-8000-0000000000a2";
    const c = k.module.find((x) => x.manifest.name === "chat")!;
    const sende = async (unterhaltungId: string, nachrichtId: string) => {
      await c.kontext.db!.tx(null, (cl) => c.kontext.events.senden(cl, "chat.nachricht_gesendet", { unterhaltungId, nachrichtId, absenderId: anna.id, empfaengerId: dora.id }));
      await k.queue!.verteilen();
    };
    const n = () => zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${dora.id}' AND typ = 'chat.nachricht_gesendet'`);
    await sende(U1, "00000000-0000-4000-8000-0000000000b1");
    await warte(async () => await n() === 1);
    await sende(U1, "00000000-0000-4000-8000-0000000000b2");
    await sende(U2, "00000000-0000-4000-8000-0000000000b3");
    await warte(async () => await n() === 2);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await n(), 2, "U1 bleibt eine Zeile");
    const l = await (await holen("/api/benachrichtigungen", dora.cookie)).json();
    assert.deepEqual(l.benachrichtigungen.map((b: { bezug: string }) => b.bezug).sort(), [U1, U2]);
    assert.ok(!JSON.stringify(l).includes("inhalt"), "kein Nachrichtentext");
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    await m.manifest.loeschen!(dora.id, m.kontext);
  });

  test("matching.treffer legt eine Benachrichtigung für userId an, doppelt zugestellt bleibt eine", async () => {
    const m = k.module.find((x) => x.manifest.name === "benachrichtigungen")!;
    const treffer = "00000000-0000-4000-8000-0000000000aa";
    const e = { trefferId: treffer, userId: ben.id, mitId: anna.id };
    await m.manifest.events!.hoert!["matching.treffer"]!(e, m.kontext);
    await m.manifest.events!.hoert!["matching.treffer"]!(e, m.kontext);
    const zeilen = (await admin(`SELECT typ, bezug, daten FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${ben.id}'`, DB)).rows;
    assert.deepEqual(zeilen, [{ typ: "matching.treffer", bezug: treffer, daten: { trefferId: treffer, mitId: anna.id } }]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${anna.id}' AND typ = 'matching.treffer'`), 0, "nur der genannte Empfänger");
    await assert.rejects(m.manifest.events!.hoert!["matching.treffer"]!({ trefferId: treffer, userId: ben.id }, m.kontext), "ohne mitId ungültig");
    await admin(`DELETE FROM benachrichtigungen.benachrichtigungen WHERE typ = 'matching.treffer'`, DB);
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
  test("board.antwort: Benachrichtigung für den Autor, Bezug = Beitrag, mehrere Antworten ergeben eine Zeile", async () => {
    const dana = await konto("dana@example.at");
    const B = "00000000-0000-4000-8000-0000000000b1";
    const senden = async (antwortId: string) => {
      const m = k.module.find((x) => x.manifest.name === "board")!;
      await m.kontext.db!.tx(null, (c) => m.kontext.events.senden(c, "board.antwort", { beitragId: B, antwortId, von: ben.id, an: dana.id }));
      await k.queue!.verteilen();
    };
    await senden("00000000-0000-4000-8000-0000000000a1");
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM benachrichtigungen.benachrichtigungen WHERE user_id = '${dana.id}'`) === 1);
    await senden("00000000-0000-4000-8000-0000000000a2");
    await new Promise((r) => setTimeout(r, 500));
    const r = await (await holen("/api/benachrichtigungen", dana.cookie)).json();
    assert.equal(r.benachrichtigungen.length, 1);
    assert.equal(r.benachrichtigungen[0].typ, "board.antwort");
    assert.equal(r.benachrichtigungen[0].bezug, B);
    assert.deepEqual(r.benachrichtigungen[0].daten, { beitragId: B });
  });
});
