import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, fkOhneIndex, ladeKernel, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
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

  before(async () => {
    t = await testDb(DB, ["konto", "moderation"]);
    k = await ladeKernel({
      manifeste: [moderation], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, moderation: { meldungenProTag: 3 } } },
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

  test("Export ohne Melder, Löschen, konto.geloescht, Aufräum-Job, Smoke, FK-Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "moderation")!;
    const e = await m.manifest.export!(ben.id, m.kontext) as { gemeldet: unknown[]; ueberMich: Record<string, unknown>[] };
    assert.equal(e.gemeldet.length, 1);
    assert.equal(e.ueberMich.length, 3);
    assert.ok(e.ueberMich.every((x) => !("melderId" in x) && !("text" in x)), "Auskunft verrät keinen Melder");

    await admin(`UPDATE moderation.meldungen SET erstellt = now() - interval '400 days' WHERE melder_id = '${ben.id}'`, DB);
    await m.manifest.jobs!["alte-meldungen-loeschen"]!.handler({}, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM moderation.meldungen WHERE melder_id = '${ben.id}'`), 0);

    await m.manifest.loeschen!(anna.id, m.kontext);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.meldungen"), 0);

    assert.equal((await senden("/api/moderation/meldung", { gemeldetId: ben.id, grund: "fake" }, mod.cookie)).status, 202);
    const konto = k.module.find((x) => x.manifest.name === "konto")!;
    await konto.manifest.loeschen!(ben.id, konto.kontext);
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && await zahl("SELECT count(*)::int AS n FROM moderation.meldungen") > 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await zahl("SELECT count(*)::int AS n FROM moderation.meldungen"), 0, "konto.geloescht räumt auf");

    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["moderation"]), []); } finally { await c.end(); }
  });
});
