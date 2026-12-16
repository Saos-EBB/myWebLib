import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import moderation from "./index";

describe("moderation ohne DB", () => {
  test("Manifest gültig, Kernel lädt es ohne DB", async () => {
    assert.deepEqual(pruefeManifest(moderation), []);
    const k = await ladeKernel({ manifeste: [moderation], tenant: { module: { moderation: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "moderation"));
    await k.stoppen();
  });
  test("Config falsch → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [moderation], tenant: { module: { moderation: { gruende: [] } } }, log: () => {} }));
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_moderation_test";

describe("moderation gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const events: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Sperren.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "moderation.gesperrt": async (d) => { events.push(["gesperrt", d]); },
      "moderation.entsperrt": async (d) => { events.push(["entsperrt", d]); },
    } },
  });

  // Ersatz für chat: sendet chat.gemeldet wie das echte Modul (gleiches Schema).
  const chat = defineModul({
    name: "chat", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "chat.gemeldet": z.object({ nachrichtId: z.uuid(), unterhaltungId: z.uuid(), melderId: z.uuid(), gemeldetId: z.uuid(), grund: z.string(), text: z.string() }) } },
  });

  // Ersatz für board: sendet board.gemeldet wie das echte Modul (gleiches Schema).
  const board = defineModul({
    name: "board", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "board.gemeldet": z.object({
      melderId: z.uuid(), gemeldetId: z.uuid(), beitragId: z.uuid(), antwortId: z.uuid().nullable(), grund: z.string(), text: z.string(),
    }) } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "moderation", "hoerer", "chat", "board"]);
    k = await ladeKernel({
      manifeste: [moderation, hoerer, chat, board], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, moderation: { meldungenProTag: 3, autoSperre: { schwelle: 2 } }, hoerer: {}, chat: {}, board: {} } },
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
  let anna: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  let mod: { id: string; cookie: string };
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;

  test("melden: 401 ohne Sitzung, 400 bei unbekanntem Grund und sich selbst, 202, doppelt keine zweite Zeile, Tagesgrenze 429", async () => {
    anna = await konto("anna@example.at");
    ben = await konto("ben@example.at");
    mod = await konto("mod@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('moderation', '{moderation.bearbeiten}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${mod.id}', 'moderation')`, DB);

    const m = { gemeldetId: ben.id, grund: "spam", quelle: "profil", text: "wirbt für Krypto" };
    assert.equal((await senden("/api/moderation/meldung", m)).status, 401);
    assert.equal((await senden("/api/moderation/meldung", { ...m, grund: "langweilig" }, anna.cookie)).status, 400);
    assert.equal((await senden("/api/moderation/meldung", { ...m, gemeldetId: anna.id }, anna.cookie)).status, 400);
    const a = await senden("/api/moderation/meldung", m, anna.cookie);
    assert.equal(a.status, 202);
    assert.deepEqual(await a.json(), { gemeldet: true, neu: true });
    const b = await senden("/api/moderation/meldung", m, anna.cookie);
    assert.equal(b.status, 202);
    assert.deepEqual(await b.json(), { gemeldet: true, neu: false });
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.meldungen"), 1);
    assert.equal((await senden("/api/moderation/meldung", { ...m, inhaltId: "00000000-0000-4000-8000-000000000001" }, anna.cookie)).status, 202);
    assert.equal((await senden("/api/moderation/meldung", { ...m, inhaltId: "00000000-0000-4000-8000-000000000002" }, anna.cookie)).status, 202);
    assert.equal((await senden("/api/moderation/meldung", { ...m, inhaltId: "00000000-0000-4000-8000-000000000003" }, anna.cookie)).status, 429);
    assert.equal((await senden("/api/moderation/meldung", { gemeldetId: anna.id, grund: "belaestigung" }, ben.cookie)).status, 202);
    assert.deepEqual(await (await holen("/api/moderation/gruende")).json(), { gruende: ["belaestigung", "spam", "fake", "sexuell", "gewalt", "sonstiges"] });
  });

  test("Liste und Abschließen nur mit moderation.bearbeiten", async () => {
    assert.equal((await holen("/api/moderation/meldungen")).status, 401);
    assert.equal((await holen("/api/moderation/meldungen", anna.cookie)).status, 403);
    const r = await holen(`/api/moderation/meldungen?gemeldet=${ben.id}`, mod.cookie);
    assert.equal(r.status, 200);
    const { meldungen } = await r.json();
    assert.equal(meldungen.length, 3);
    assert.equal(meldungen[0].offenGegenPerson, 1, "verschiedene Melder zählen, nicht Meldungen");
    const id = meldungen[0].id;
    assert.equal((await senden(`/api/moderation/meldungen/${id}/abschliessen`, { status: "verworfen" }, anna.cookie)).status, 403);
    const z = await senden(`/api/moderation/meldungen/${id}/abschliessen`, { status: "verworfen", notiz: "kein Spam" }, mod.cookie);
    assert.equal(z.status, 200);
    const zj = await z.json();
    assert.equal(zj.status, "verworfen");
    assert.equal(zj.bearbeitetVon, mod.id);
    assert.equal((await senden(`/api/moderation/meldungen/${id}/abschliessen`, { status: "erledigt" }, mod.cookie)).status, 404, "nur offene");
    assert.equal((await holen(`/api/moderation/meldungen?status=verworfen`, mod.cookie).then((x) => x.json())).meldungen.length, 1);
  });

  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };

  test("Auto-Sperre: erst ab 2 verschiedenen Meldern, nur auf Zeit, einmal; Event an Hörer", async () => {
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.sperren"), 0, "zwei Meldungen derselben Person reichen nicht");
    assert.equal((await senden("/api/moderation/meldung", { gemeldetId: ben.id, grund: "fake" }, mod.cookie)).status, 202);
    const s = (await admin(`SELECT von, extract(epoch FROM bis - erstellt)::int / 3600 AS stunden FROM moderation.sperren WHERE user_id = '${ben.id}'`, DB)).rows;
    assert.equal(s.length, 1);
    assert.equal(s[0].von, null);
    assert.equal(s[0].stunden, 72);
    await warte(() => events.length > 0);
    assert.equal((events[0] as [string, { id: string; automatisch: boolean; bis: string }])[1].automatisch, true);
    assert.deepEqual((events[0] as [string, { id: string }])[0], "gesperrt");
    assert.equal((events[0] as [string, { id: string }])[1].id, ben.id);
    assert.equal((await senden("/api/moderation/meldung", { gemeldetId: ben.id, grund: "spam" }, mod.cookie)).status, 202);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.sperren"), 1, "laufende Sperre wird nicht verdoppelt");
  });

  test("Sperre von Hand: ohne Recht 403, sich selbst 400, ersetzt die laufende, aufheben sendet entsperrt", async () => {
    assert.equal((await senden("/api/moderation/sperre", { userId: ben.id, grund: "x" }, anna.cookie)).status, 403);
    assert.equal((await senden("/api/moderation/sperre", { userId: mod.id, grund: "x" }, mod.cookie)).status, 400);
    const r = await senden("/api/moderation/sperre", { userId: ben.id, grund: "wiederholt Spam" }, mod.cookie);
    assert.equal(r.status, 201);
    assert.equal((await r.json()).bis, null, "ohne stunden dauerhaft");
    const aktiv = (await (await holen("/api/moderation/sperren", mod.cookie)).json()).sperren;
    assert.equal(aktiv.length, 1);
    assert.equal(aktiv[0].von, mod.id);
    await warte(() => events.length >= 2);
    assert.deepEqual(events[1], ["gesperrt", { id: ben.id, bis: null, automatisch: false }]);
    assert.equal((await senden(`/api/moderation/sperre/${ben.id}/aufheben`, { grund: "Einspruch" }, anna.cookie)).status, 403);
    assert.equal((await senden(`/api/moderation/sperre/${ben.id}/aufheben`, { grund: "Einspruch" }, mod.cookie)).status, 204);
    assert.equal((await senden(`/api/moderation/sperre/${ben.id}/aufheben`, { grund: "Einspruch" }, mod.cookie)).status, 404);
    await warte(() => events.length >= 3);
    assert.deepEqual(events[2], ["entsperrt", { id: ben.id }]);
    assert.equal((await (await holen("/api/moderation/sperren", mod.cookie)).json()).sperren.length, 0);
    const audit = (await admin("SELECT modul, akteur, aktion, ziel, grund, details FROM kernel.audit WHERE modul = 'moderation' ORDER BY id", DB)).rows;
    assert.deepEqual(audit.map((z) => [z.aktion, z.ziel]), [["meldung_verworfen", audit[0].ziel], ["gesperrt", ben.id], ["gesperrt", ben.id], ["entsperrt", ben.id]]);
    assert.equal(audit[1].details.automatisch, true);
    assert.equal(audit[2].akteur, mod.id);
    assert.equal(audit[2].grund, "wiederholt Spam");
    assert.equal(audit[3].grund, "Einspruch");
  });

  test("chat.gemeldet legt eine Meldung quelle=chat an, doppelt zugestellt = eine Zeile, Tagesgrenze greift", async () => {
    const dora = await konto("dora@example.at");
    const erik = await konto("erik@example.at");
    const U = "00000000-0000-4000-8000-0000000000a1";
    const nachricht = (i: number) => `00000000-0000-4000-8000-0000000000b${i}`;
    const c = k.module.find((x) => x.manifest.name === "chat")!;
    const melde = async (melderId: string, gemeldetId: string, nachrichtId: string) => {
      await c.kontext.db!.tx(null, (cl) => c.kontext.events.senden(cl, "chat.gemeldet", { nachrichtId, unterhaltungId: U, melderId, gemeldetId, grund: "belaestigung", text: "Notiz der Meldenden" }));
      await k.queue!.verteilen();
    };
    const warte = async (bis: () => Promise<boolean>) => {
      for (let i = 0; i < 150 && !(await bis()); i++) await new Promise((r) => setTimeout(r, 100));
      assert.ok(await bis(), "Zeitüberschreitung");
    };
    const zeilen = () => zahl(`SELECT count(*)::int AS n FROM moderation.meldungen WHERE melder_id = '${dora.id}' AND quelle = 'chat'`);
    await melde(dora.id, erik.id, nachricht(1));
    await warte(async () => await zeilen() === 1);
    await melde(dora.id, erik.id, nachricht(1));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await zeilen(), 1, "doppelt zugestellt");
    const z1 = (await admin(`SELECT inhalt_id, grund, text, gemeldet_id FROM moderation.meldungen WHERE melder_id = '${dora.id}'`, DB)).rows[0];
    assert.deepEqual(z1, { inhalt_id: nachricht(1), grund: "belaestigung", text: "Notiz der Meldenden", gemeldet_id: erik.id });
    // meldungenProTag = 3: die vierte Meldung innerhalb von 24 Stunden wird verworfen, nicht wiederholt.
    for (const i of [2, 3]) await melde(dora.id, erik.id, nachricht(i));
    await warte(async () => await zeilen() === 3);
    await melde(dora.id, erik.id, nachricht(4));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await zeilen(), 3, "Tagesgrenze");
    // Nachzügler (die doppelte und die verworfene Zustellung) abwarten, bevor aufgeräumt wird.
    await k.queue!.verteilen();
    await new Promise((r) => setTimeout(r, 2000));
    await admin(`DELETE FROM moderation.meldungen WHERE melder_id = '${dora.id}'`, DB);
  });

  test("board.gemeldet: legt Meldung mit quelle board an, doppelt keine zweite Zeile, falsche Fälle still verworfen, Tagesgrenze", async () => {
    const dora = await konto("dora@example.at");
    const carl = await konto("carl@example.at");
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const melde = async (m: Partial<{ melderId: string; gemeldetId: string; beitragId: string; antwortId: string | null; grund: string }>) => {
      const b = k.module.find((x) => x.manifest.name === "board")!;
      await b.kontext.db!.tx(null, (c) => b.kontext.events.senden(c, "board.gemeldet", { melderId: dora.id, gemeldetId: carl.id, beitragId: id(1), antwortId: null, grund: "spam", text: "Werbung", ...m }));
      await k.queue!.verteilen();
    };
    // Event kommt asynchron: auf die erwartete Zahl warten, bei "nichts passiert" kurz stillhalten.
    const erwarte = async (n: number) => {
      for (let i = 0; i < 100 && await meldungen() !== n; i++) { await k.queue!.verteilen(); await new Promise((r) => setTimeout(r, 100)); }
      assert.equal(await meldungen(), n);
    };
    const still = async () => { await k.queue!.verteilen(); await new Promise((r) => setTimeout(r, 2500)); };
    const meldungen = () => zahl(`SELECT count(*)::int AS n FROM moderation.meldungen WHERE melder_id = '${dora.id}' AND quelle = 'board'`);
    await melde({});
    await erwarte(1);
    assert.equal((await admin(`SELECT inhalt_id, gemeldet_id, text FROM moderation.meldungen WHERE melder_id = '${dora.id}'`, DB)).rows[0].inhalt_id, id(1));
    await melde({});
    await still();
    assert.equal(await meldungen(), 1, "doppelt zugestellt: keine zweite Zeile");
    await melde({ antwortId: id(2) });
    await erwarte(2);
    assert.equal((await admin(`SELECT inhalt_id FROM moderation.meldungen WHERE melder_id = '${dora.id}' ORDER BY erstellt DESC LIMIT 1`, DB)).rows[0].inhalt_id, id(2));
    await melde({ grund: "langweilig", beitragId: id(3) });
    await melde({ gemeldetId: dora.id, beitragId: id(3) });
    await still();
    assert.equal(await meldungen(), 2, "unbekannter Grund und sich selbst: still verworfen");
    await melde({ beitragId: id(4) });
    await erwarte(3);
    await melde({ beitragId: id(5) });
    await still();
    assert.equal(await meldungen(), 3, "meldungenProTag erreicht: still verworfen");
    await admin(`DELETE FROM moderation.meldungen WHERE melder_id = '${dora.id}'`, DB);
  });

  test("Export ohne Melder, Löschen, konto.geloescht, Aufräum-Job, Smoke, FK-Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "moderation")!;
    const e = await m.manifest.export!(ben.id, m.kontext) as { gemeldet: unknown[]; ueberMich: Record<string, unknown>[] };
    assert.equal(e.gemeldet.length, 1);
    assert.equal(e.ueberMich.length, 4, "zweite offene Meldung von mod ohne Inhalt zählt nicht doppelt");
    assert.equal((e as unknown as { sperren: unknown[] }).sperren.length, 2);
    assert.ok(e.ueberMich.every((x) => !("melderId" in x) && !("text" in x)), "Auskunft verrät keinen Melder");

    await admin(`UPDATE moderation.meldungen SET erstellt = now() - interval '400 days' WHERE melder_id = '${ben.id}'`, DB);
    await m.manifest.jobs!["alte-meldungen-loeschen"]!.handler({}, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM moderation.meldungen WHERE melder_id = '${ben.id}'`), 0);

    await m.manifest.loeschen!(anna.id, m.kontext);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.meldungen"), 1, "nur die Meldung von mod über ben bleibt");
    const konto = k.module.find((x) => x.manifest.name === "konto")!;
    await konto.manifest.loeschen!(ben.id, konto.kontext);
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && await zahl("SELECT count(*)::int AS n FROM moderation.meldungen") > 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.meldungen"), 0, "konto.geloescht räumt auf");
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.sperren"), 0);

    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["moderation"]), []); } finally { await c.end(); }
  });
});
