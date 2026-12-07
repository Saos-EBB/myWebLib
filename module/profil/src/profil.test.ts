import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, defineModul, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import profil, { darfSehen } from "./index";

describe("profil ohne DB", () => {
  test("Manifest gültig, Kernel lädt es ohne DB", async () => {
    assert.deepEqual(pruefeManifest(profil), []);
    const k = await ladeKernel({ manifeste: [profil], tenant: { module: { profil: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "profil"));
    await k.stoppen();
  });

  test("Config falsch → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [profil], tenant: { module: { profil: { sichtbarkeit: "alle" } } }, log: () => {} }));
  });

  test("Sichtbarkeit: eigenes und Moderation immer, sonst nach Stufe", () => {
    const gast = null;
    const anna = { id: "a", rechte: new Set<string>() };
    const mod = { id: "m", rechte: new Set(["profil.moderieren"]) };
    const p = (sichtbarkeit: "oeffentlich" | "angemeldet" | "privat") => ({ user_id: "a", sichtbarkeit });
    assert.deepEqual([gast, { id: "b", rechte: new Set<string>() }, anna, mod].map((n) => darfSehen(p("privat"), n)), [false, false, true, true]);
    assert.deepEqual([gast, { id: "b", rechte: new Set<string>() }].map((n) => darfSehen(p("angemeldet"), n)), [false, true]);
    assert.equal(darfSehen(p("oeffentlich"), gast), true);
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_profil_test";

describe("profil gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const geaendert: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Profil-Events.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "profil.geaendert": async (d) => { geaendert.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "profil", "hoerer"]);
    k = await ladeKernel({
      manifeste: [profil, hoerer], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, profil: { pflichtfelder: ["ueber_mich"] }, hoerer: {} } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const senden = (methode: string, pfad: string, body?: unknown, cookie?: string) => fetch(url + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const holen = (pfad: string, cookie?: string) => fetch(url + pfad, { headers: cookie ? { cookie } : {} });
  async function konto(email: string): Promise<{ id: string; cookie: string }> {
    await senden("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };

  let anna: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  let mod: { id: string; cookie: string };

  test("eigenes Profil anlegen: ohne Sitzung 401, Pflichtfeld fehlt 400, sonst 200 + Event-Snapshot", async () => {
    anna = await konto("anna@example.at");
    ben = await konto("ben@example.at");
    mod = await konto("mod@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('moderation', '{profil.moderieren}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${mod.id}', 'moderation')`, DB);

    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Anna" })).status, 401);
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Anna" }, anna.cookie)).status, 400);
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: " ", felder: { ueber_mich: "x" } }, anna.cookie)).status, 400);
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Anna", felder: { "Böse Taste": "x", ueber_mich: "x" } }, anna.cookie)).status, 400);
    const r = await senden("PUT", "/api/profil", { anzeigename: " Anna ", felder: { ueber_mich: "Hallo" } }, anna.cookie);
    assert.equal(r.status, 200);
    const p = await r.json();
    assert.equal(p.anzeigename, "Anna");
    assert.equal(p.sichtbarkeit, "angemeldet", "Standard aus der Config");
    await warte(() => geaendert.length > 0);
    assert.deepEqual(geaendert, [{ id: anna.id, anzeigename: "Anna", bildMedienId: null, sichtbarkeit: "angemeldet" }]);
  });

  test("lesen nach Sichtbarkeit; privat und unbekannt sehen gleich aus (404)", async () => {
    const pfad = `/api/profil/${anna.id}`;
    assert.equal((await holen(pfad)).status, 404, "angemeldet: Gast sieht nichts");
    assert.equal((await holen(pfad, ben.cookie)).status, 200);
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Anna", felder: { ueber_mich: "Hallo" }, sichtbarkeit: "privat" }, anna.cookie)).status, 200);
    assert.equal((await holen(pfad, ben.cookie)).status, 404);
    assert.equal((await holen(pfad, anna.cookie)).status, 200, "eigenes immer");
    assert.equal((await holen(pfad, mod.cookie)).status, 200, "Moderation immer");
    assert.equal((await holen("/api/profil/00000000-0000-4000-8000-000000000000", mod.cookie)).status, 404);
    assert.equal((await holen("/api/profil/kein-uuid")).status, 404);
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Anna", felder: { ueber_mich: "Hallo" }, sichtbarkeit: "oeffentlich" }, anna.cookie)).status, 200);
    assert.equal((await holen(pfad)).status, 200);
  });

  test("fremdes Profil bearbeiten: ohne Recht 403, Moderation mit Grund 200", async () => {
    const pfad = `/api/profil/${anna.id}`;
    assert.equal((await senden("PUT", pfad, { anzeigename: "Gehackt", grund: "x" })).status, 401);
    assert.equal((await senden("PUT", pfad, { anzeigename: "Gehackt", grund: "x" }, ben.cookie)).status, 403);
    assert.equal((await senden("PUT", pfad, { anzeigename: "Ersetzt" }, mod.cookie)).status, 400, "Grund ist Pflicht");
    const r = await senden("PUT", pfad, { anzeigename: "Ersetzt", grund: "beleidigender Name" }, mod.cookie);
    assert.equal(r.status, 200);
    const p = await r.json();
    assert.equal(p.anzeigename, "Ersetzt");
    assert.deepEqual(p.felder, { ueber_mich: "Hallo" }, "nicht genannte Felder bleiben");
    const nur = await senden("PUT", pfad, { sichtbarkeit: "angemeldet", grund: "nur Sichtbarkeit" }, mod.cookie);
    assert.equal(nur.status, 200);
    assert.equal((await nur.json()).anzeigename, "Ersetzt");
    assert.equal((await senden("PUT", `/api/profil/${ben.id}`, { anzeigename: "X", grund: "y" }, mod.cookie)).status, 404, "kein Profil, keins anlegen");
    const audit = (await admin("SELECT akteur, aktion, ziel, grund, details FROM kernel.audit WHERE modul = 'profil' ORDER BY id", DB)).rows;
    assert.deepEqual(audit, [
      { akteur: mod.id, aktion: "moderiert", ziel: anna.id, grund: "beleidigender Name", details: { felder: ["anzeigename"] } },
      { akteur: mod.id, aktion: "moderiert", ziel: anna.id, grund: "nur Sichtbarkeit", details: { felder: ["sichtbarkeit"] } },
    ]);
  });

  test("Export, Löschen, konto.geloescht entfernt das Profil; Schema ohne FK ohne Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "profil")!;
    const daten = await m.manifest.export!(anna.id, m.kontext) as { profil: { anzeigename: string } | null };
    assert.equal(daten.profil?.anzeigename, "Ersetzt");
    assert.equal((await senden("PUT", "/api/profil", { anzeigename: "Ben", felder: { ueber_mich: "B" } }, ben.cookie)).status, 200);
    await m.manifest.loeschen!(ben.id, m.kontext);
    assert.equal((await admin(`SELECT count(*)::int AS n FROM profil.profile WHERE user_id = '${ben.id}'`, DB)).rows[0].n, 0);

    const konto = k.module.find((x) => x.manifest.name === "konto")!;
    await konto.manifest.loeschen!(anna.id, konto.kontext);
    const leer = async () => (await admin(`SELECT count(*)::int AS n FROM profil.profile WHERE user_id = '${anna.id}'`, DB)).rows[0].n === 0;
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !(await leer()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await leer(), "Profil nach konto.geloescht weg");

    const s = await k.smoke();
    assert.ok(s.ok, JSON.stringify(s));
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["profil"]), []); } finally { await c.end(); }
  });
});
