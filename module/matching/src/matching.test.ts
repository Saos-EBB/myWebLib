import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, defineModul, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import matching from "./index";

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Fake für das Modul profil (kein Import zwischen Modulen): `matching` braucht es, die Snapshots kommen als Event. */
const profil = defineModul({
  name: "profil", version: "0.0.0", zweck: "Fake für Tests.", braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, config: z.object({}).strict(),
});

/** Fake für das Modul orte: gleiche Port-Form wie module/orte (ortId ganzzahlig, Stufen statt Kilometer). */
const ORTE: Record<number, { ortId: number; name: string; entfernung: "<5" | "<10" | "<25" | "<50" | ">50" }[]> = {
  1: [{ ortId: 1, name: "Linz", entfernung: "<5" }, { ortId: 2, name: "Wels", entfernung: "<25" }],
};
const orte = defineModul({
  name: "orte", version: "0.0.0", zweck: "Fake für Tests.", braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  config: z.object({}).strict(),
  ports: {
    im_umkreis: {
      ein: z.object({ punkt: z.object({ ortId: z.number().int() }), km: z.number().int(), max: z.number().int() }).strict(),
      aus: z.array(z.object({ ortId: z.number().int(), name: z.string(), entfernung: z.enum(["<5", "<10", "<25", "<50", ">50"]) }).strict()),
      fn: async (ein: { punkt: { ortId: number } }) => ORTE[ein.punkt.ortId] ?? [],
    },
  },
});

describe("matching ohne DB", () => {
  test("Manifest gültig, Kernel lädt es ohne DB", async () => {
    assert.deepEqual(pruefeManifest(matching), []);
    const k = await ladeKernel({ manifeste: [profil, matching], tenant: { module: { profil: {}, matching: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "matching"));
    await k.stoppen();
  });

  test("Config: Grenzen und unbekannte Felder", async () => {
    for (const cfg of [{ deckGroesse: 0 }, { deckGroesse: 51 }, { umkreisKm: 0 }, { skipTage: -1 }, { x: 1 }]) {
      await assert.rejects(ladeKernel({ manifeste: [profil, matching], tenant: { module: { profil: {}, matching: cfg } }, log: () => {} }), JSON.stringify(cfg));
    }
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

interface Umgebung { k: Kernel; t: TestDb; host: Host; url: string; behandler: (name: string, daten: unknown) => Promise<void>; abbau: () => Promise<void> }

async function starte(db: string, mitOrte: boolean, treffer: unknown[]): Promise<Umgebung> {
  const hoerer = defineModul({
    name: "hoerer", version: "0.0.0", zweck: "Sammelt matching.treffer.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, config: z.object({}).strict(),
    events: { hoert: { "matching.treffer": async (d) => { treffer.push(d); } } },
  });
  const t = await testDb(db, ["konto", "matching", "profil", "hoerer", ...(mitOrte ? ["orte"] : [])], { fakes: ["orte"] });
  const k = await ladeKernel({
    manifeste: [profil, matching, hoerer, ...(mitOrte ? [orte] : [])], log: () => {}, db: t.db,
    tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, profil: {}, matching: { deckGroesse: 3, skipTage: 30 }, hoerer: {}, ...(mitOrte ? { orte: {} } : {}) } },
  });
  const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
  const url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  const m = k.module.find((x) => x.manifest.name === "matching")!;
  return {
    k, t, host, url,
    behandler: (name, daten) => m.manifest.events!.hoert![name]!(daten, m.kontext),
    abbau: async () => { await host.stoppen(); await k.stoppen(); await t.abraeumen(); },
  };
}

function helfer(u: () => Umgebung) {
  const senden = (methode: string, pfad: string, body?: unknown, cookie?: string) => fetch(u().url + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  async function konto(email: string): Promise<{ id: string; cookie: string }> {
    await senden("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const profilEvent = (id: string, anzeigename: string, sichtbarkeit = "angemeldet") =>
    u().behandler("profil.geaendert", { id, anzeigename, bildMedienId: null, sichtbarkeit });
  const deck = async (cookie: string) => {
    const r = await senden("GET", "/api/matching/deck", undefined, cookie);
    assert.equal(r.status, 200);
    return (await r.json()) as { karten: { id: string; anzeigename: string; bildMedienId: string | null; entfernung: string | null }[]; ortId: number | null };
  };
  const ids = async (cookie: string) => (await deck(cookie)).karten.map((x) => x.id).sort();
  const swipe = (cookie: string, zielId: string, aktion: string) => senden("POST", "/api/matching/swipe", { zielId, aktion }, cookie);
  /** Verteilt die Queue; mit `bis` wartet es (höchstens 15 s), bis die Bedingung gilt, sonst eine kurze Frist für „kommt nichts“. */
  const warte = async (bis?: () => boolean) => {
    await u().k.queue!.verteilen();
    for (let i = 0; i < 150 && (bis ? !bis() : i < 3); i++) { await new Promise((r) => setTimeout(r, 100)); await u().k.queue!.verteilen(); }
    if (bis) assert.ok(bis(), "Zeitüberschreitung");
  };
  const zahl = async (sql: string, db: string) => (await admin(sql, db)).rows[0].n as number;
  return { senden, konto, profilEvent, deck, ids, swipe, warte, zahl };
}

describe("matching mit DB, ohne orte", { skip }, () => {
  const DB = "matching_test";
  const treffer: { trefferId: string; userId: string; mitId: string }[] = [];
  let u: Umgebung;
  const h = helfer(() => u);
  let anna: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  let cem: { id: string; cookie: string };
  const [X1, X2, X3, X4, X5] = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)] as [string, string, string, string, string];

  before(async () => {
    u = await starte(DB, false, treffer);
    anna = await h.konto("anna@example.at");
    ben = await h.konto("ben@example.at");
    cem = await h.konto("cem@example.at");
    for (const [id, n] of [[anna.id, "Anna"], [ben.id, "Ben"], [cem.id, "Cem"]] as const) await h.profilEvent(id, n);
  });
  after(async () => { await u?.abbau(); });

  test("Manifest, Smoke, Schema ohne FK ohne Index, nur eigenes Schema", async () => {
    const s = await u.k.smoke();
    assert.ok(s.ok, JSON.stringify(s));
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: u.t.db.migratorUrl });
    await c.connect();
    try {
      assert.deepEqual(await fkOhneIndex(c, ["matching"]), []);
      const { rows } = await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'matching' ORDER BY 1");
      assert.deepEqual(rows.map((r) => r.table_name), ["kandidaten", "sperren", "standort", "swipes", "treffer"]);
    } finally { await c.end(); }
  });

  test("Grenzen: ohne Sitzung 401, ungültige Bodies 400, Selbst-Swipe 400, Ziel unbekannt 404", async () => {
    assert.equal((await h.senden("GET", "/api/matching/deck")).status, 401);
    assert.equal((await h.senden("GET", "/api/matching/treffer")).status, 401);
    assert.equal((await h.senden("POST", "/api/matching/swipe", { zielId: ben.id, aktion: "like" })).status, 401);
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: null })).status, 401);
    assert.equal((await h.swipe(anna.cookie, ben.id, "mag")).status, 400);
    assert.equal((await h.swipe(anna.cookie, "kein-uuid", "like")).status, 400);
    assert.equal((await h.senden("POST", "/api/matching/swipe", { zielId: ben.id, aktion: "like", extra: 1 }, anna.cookie)).status, 400);
    assert.equal((await h.swipe(anna.cookie, anna.id, "like")).status, 400, "Selbst-Swipe");
    const unbekannt = await h.swipe(anna.cookie, uuid(99), "like");
    assert.equal(unbekannt.status, 404);
    assert.doesNotMatch(JSON.stringify(await unbekannt.json()), /matching\.|select|pg_|stack/i, "keine Interna");
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: 1 }, anna.cookie)).status, 400, "orte nicht aktiv");
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: null }, anna.cookie)).status, 400);
  });

  test("Deck: ohne mich, ohne privat, ohne Kandidaten ohne Profil, höchstens deckGroesse, entfernung null", async () => {
    const stranger = await h.konto("ohneprofil@example.at"); // Konto ohne Profil: nie im Deck
    void stranger;
    await h.profilEvent(X1, "X1"); await h.profilEvent(X2, "X2"); await h.profilEvent(X3, "X3");
    await h.profilEvent(X4, "X4", "privat");
    const d = await h.deck(anna.cookie);
    assert.equal(d.karten.length, 3, "höchstens deckGroesse");
    assert.equal(d.ortId, null);
    for (const k of d.karten) {
      assert.ok(![anna.id, X4, stranger.id].includes(k.id));
      assert.equal(k.entfernung, null);
      assert.deepEqual(Object.keys(k).sort(), ["anzeigename", "bildMedienId", "entfernung", "id"]);
    }
    // Kleinere Menge: Ben sieht alle übrigen, nie sich selbst
    assert.ok(!(await h.ids(ben.cookie)).includes(ben.id));
  });

  test("profil.geaendert: legt an, aktualisiert, doppelt gleich; privat → raus", async () => {
    await admin("TRUNCATE matching.kandidaten, matching.swipes, matching.treffer", DB);
    await h.profilEvent(anna.id, "Anna"); await h.profilEvent(ben.id, "Ben"); await h.profilEvent(cem.id, "Cem");
    await h.profilEvent(X1, "Eins"); await h.profilEvent(X1, "Eins");
    assert.equal(await h.zahl(`SELECT count(*)::int AS n FROM matching.kandidaten WHERE user_id = '${X1}'`, DB), 1);
    await h.profilEvent(X1, "Eins neu");
    assert.equal((await h.deck(anna.cookie)).karten.find((x) => x.id === X1)?.anzeigename, "Eins neu");
    await h.profilEvent(X1, "Eins neu", "privat");
    assert.ok(!(await h.ids(anna.cookie)).includes(X1));
    await h.profilEvent(X1, "Eins neu", "angemeldet");
    assert.ok((await h.ids(anna.cookie)).includes(X1));
    await assert.rejects(u.behandler("profil.geaendert", { id: "x" }), "ungültiges Event wird nicht still verschluckt");
  });

  test("Treffer nur bei gegenseitigem Like: genau zwei Events, kein zweiter Treffer", async () => {
    treffer.length = 0;
    let r = await (await h.swipe(anna.cookie, ben.id, "like")).json();
    assert.deepEqual(r, { treffer: false, trefferId: null });
    await h.warte();
    assert.equal(treffer.length, 0);

    r = await (await h.swipe(ben.cookie, anna.id, "like")).json();
    assert.equal(r.treffer, true);
    assert.match(r.trefferId, /^[0-9a-f-]{36}$/);
    await h.warte(() => treffer.length >= 2);
    assert.equal(treffer.length, 2);
    assert.deepEqual(treffer.map((e) => [e.userId, e.mitId]).sort(), [[anna.id, ben.id], [ben.id, anna.id]].sort());
    assert.ok(treffer.every((e) => e.trefferId === r.trefferId));

    // zweites Like: keine zweite Zeile, kein Event
    await h.swipe(ben.cookie, anna.id, "like");
    await h.swipe(anna.cookie, ben.id, "like");
    await h.warte();
    assert.equal(treffer.length, 2);
    assert.equal(await h.zahl("SELECT count(*)::int AS n FROM matching.treffer", DB), 1);

    // skip dann Like der Gegenseite: kein Treffer
    await h.swipe(anna.cookie, cem.id, "skip");
    const r2 = await (await h.swipe(cem.cookie, anna.id, "like")).json();
    assert.equal(r2.treffer, false);
    // erneutes Swipen überschreibt: Anna ändert auf like → jetzt Treffer
    const r3 = await (await h.swipe(anna.cookie, cem.id, "like")).json();
    assert.equal(r3.treffer, true);
    assert.equal(await h.zahl("SELECT count(*)::int AS n FROM matching.swipes", DB), 4);
    await admin("DELETE FROM matching.treffer WHERE id = '" + r3.trefferId + "'; DELETE FROM matching.swipes WHERE user_id = '" + cem.id + "' OR ziel_id = '" + cem.id + "'", DB);
  });

  test("gleichzeitige Likes ergeben genau einen Treffer", async () => {
    treffer.length = 0;
    await admin("DELETE FROM matching.swipes WHERE user_id IN ('" + ben.id + "','" + cem.id + "'); DELETE FROM matching.treffer", DB);
    const [a, b] = await Promise.all([h.swipe(ben.cookie, cem.id, "like"), h.swipe(cem.cookie, ben.id, "like")]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    const ergebnisse = [(await a.json()).treffer, (await b.json()).treffer];
    assert.equal(ergebnisse.filter(Boolean).length, 1, "genau eine Antwort meldet den neuen Treffer");
    await h.warte(() => treffer.length >= 2);
    assert.equal(await h.zahl("SELECT count(*)::int AS n FROM matching.treffer", DB), 1);
    assert.equal(treffer.length, 2);
  });

  test("Deck nach Swipe: Gelikte weg, Skip erst nach skipTage wieder da, Like nie", async () => {
    await admin("TRUNCATE matching.swipes, matching.treffer, matching.kandidaten, matching.sperren", DB);
    for (const [id, n] of [[anna.id, "Anna"], [X1, "Eins"], [X2, "Zwei"], [X3, "Drei"]] as const) await h.profilEvent(id, n);
    assert.deepEqual(await h.ids(anna.cookie), [X1, X2, X3].sort());
    assert.equal((await h.swipe(anna.cookie, X1, "skip")).status, 200);
    assert.deepEqual(await h.ids(anna.cookie), [X2, X3].sort(), "Skip sofort weg (Cache verworfen)");
    assert.equal((await h.swipe(anna.cookie, X2, "like")).status, 200);
    assert.deepEqual(await h.ids(anna.cookie), [X3]);
    await admin(`UPDATE matching.swipes SET zeit = now() - interval '29 days' WHERE user_id = '${anna.id}'`, DB);
    assert.deepEqual(await h.ids(anna.cookie), [X3], "nach 29 Tagen noch nicht");
    await admin(`UPDATE matching.swipes SET zeit = now() - interval '31 days' WHERE user_id = '${anna.id}'`, DB);
    assert.deepEqual(await h.ids(anna.cookie), [X1, X3].sort(), "Skip nach 31 Tagen wieder da, Like nie");
  });

  test("Gesperrte: nicht im Deck (auch gecacht), Swipe 404, entsperrt/abgelaufen wieder da, doppelt zugestellt egal", async () => {
    await admin("TRUNCATE matching.swipes, matching.treffer, matching.kandidaten, matching.sperren", DB);
    await h.profilEvent(anna.id, "Anna"); await h.profilEvent(ben.id, "Ben"); await h.profilEvent(cem.id, "Cem");
    await h.profilEvent(X1, "Eins");
    assert.deepEqual(await h.ids(anna.cookie), [ben.id, cem.id, X1].sort(), "Deck gecacht");
    const sperre = { id: X1, bis: null, automatisch: false };
    await u.behandler("moderation.gesperrt", sperre);
    await u.behandler("moderation.gesperrt", sperre);
    assert.deepEqual(await h.ids(anna.cookie), [ben.id, cem.id].sort(), "auch aus gecachtem Deck");
    assert.equal((await h.swipe(anna.cookie, X1, "like")).status, 404);
    assert.equal(await h.zahl("SELECT count(*)::int AS n FROM matching.sperren", DB), 1);

    await u.behandler("moderation.entsperrt", { id: X1 });
    await u.behandler("moderation.entsperrt", { id: X1 });
    assert.ok((await h.ids(anna.cookie)).includes(X1));

    await u.behandler("moderation.gesperrt", { id: X1, bis: new Date(Date.now() - 3600_000).toISOString(), automatisch: true });
    assert.ok((await h.ids(anna.cookie)).includes(X1), "bis vergangen → wieder drin");
    await u.behandler("moderation.gesperrt", { id: X1, bis: new Date(Date.now() + 3600_000).toISOString(), automatisch: true });
    assert.ok(!(await h.ids(anna.cookie)).includes(X1), "bis in der Zukunft → weg");

    // gesperrter Swiper: 403, Deck leer
    await u.behandler("moderation.gesperrt", { id: anna.id, bis: null, automatisch: false });
    assert.equal((await h.swipe(anna.cookie, ben.id, "like")).status, 403);
    assert.deepEqual((await h.deck(anna.cookie)).karten, []);
    await u.behandler("moderation.entsperrt", { id: anna.id });
    assert.equal((await h.swipe(anna.cookie, ben.id, "like")).status, 200);
  });

  test("Trefferliste ohne Gesperrte und ohne Private", async () => {
    await admin("TRUNCATE matching.swipes, matching.treffer", DB);
    await u.behandler("moderation.entsperrt", { id: X1 });
    await h.swipe(anna.cookie, ben.id, "like");
    await h.swipe(ben.cookie, anna.id, "like");
    await h.swipe(anna.cookie, cem.id, "like");
    await h.swipe(cem.cookie, anna.id, "like");
    const liste = async () => (await (await h.senden("GET", "/api/matching/treffer", undefined, anna.cookie)).json()) as { id: string; mitId: string; anzeigename: string; bildMedienId: string | null; erstellt: string }[];
    assert.deepEqual((await liste()).map((x) => x.mitId).sort(), [ben.id, cem.id].sort());
    assert.deepEqual(Object.keys((await liste())[0]!).sort(), ["anzeigename", "bildMedienId", "erstellt", "id", "mitId"]);
    await u.behandler("moderation.gesperrt", { id: ben.id, bis: null, automatisch: false });
    assert.deepEqual((await liste()).map((x) => x.mitId), [cem.id]);
    await h.profilEvent(cem.id, "Cem", "privat");
    assert.deepEqual(await liste(), []);
    await u.behandler("moderation.entsperrt", { id: ben.id });
    await h.profilEvent(cem.id, "Cem");
    assert.equal((await liste()).length, 2);
  });

  test("Export und Löschen: beide Richtungen, idempotent; konto.geloescht ebenso", async () => {
    const m = u.k.module.find((x) => x.manifest.name === "matching")!;
    const daten = await m.manifest.export!(anna.id, m.kontext) as { swipes: { zielId: string; aktion: string }[]; treffer: { mitId: string }[]; standort: unknown };
    assert.deepEqual(daten.swipes.map((s) => s.zielId).sort(), [ben.id, cem.id].sort());
    assert.deepEqual(daten.treffer.map((x) => x.mitId).sort(), [ben.id, cem.id].sort());
    assert.equal(daten.standort, null);
    assert.ok(!JSON.stringify(daten).includes(X1), "nichts Fremdes");

    await m.manifest.loeschen!(anna.id, m.kontext);
    await m.manifest.loeschen!(anna.id, m.kontext);
    const rest = (t: string, spalten: string) => h.zahl(`SELECT count(*)::int AS n FROM matching.${t} WHERE ${spalten.split(",").map((s) => `${s} = '${anna.id}'`).join(" OR ")}`, DB);
    assert.equal(await rest("swipes", "user_id,ziel_id"), 0);
    assert.equal(await rest("treffer", "user_a,user_b"), 0);
    assert.equal(await rest("kandidaten", "user_id"), 0);
    assert.equal(await rest("sperren", "user_id"), 0);
    assert.equal(await h.zahl("SELECT count(*)::int AS n FROM matching.swipes WHERE user_id = '" + ben.id + "' AND ziel_id = '" + anna.id + "'", DB), 0, "auch die Swipes anderer auf Anna sind weg");

    await h.profilEvent(cem.id, "Cem");
    await admin(`INSERT INTO matching.sperren (user_id) VALUES ('${cem.id}')`, DB);
    await u.behandler("konto.geloescht", { id: cem.id });
    await u.behandler("konto.geloescht", { id: cem.id });
    for (const [t, sp] of [["swipes", "user_id,ziel_id"], ["treffer", "user_a,user_b"], ["kandidaten", "user_id"], ["sperren", "user_id"], ["standort", "user_id"]] as const) {
      assert.equal(await h.zahl(`SELECT count(*)::int AS n FROM matching.${t} WHERE ${sp.split(",").map((s) => `${s} = '${cem.id}'`).join(" OR ")}`, DB), 0, t);
    }
  });
});

describe("matching mit DB und orte", { skip }, () => {
  const DB = "matching_test_orte";
  let u: Umgebung;
  const h = helfer(() => u);
  let anna: { id: string; cookie: string };
  const [NAH, FERN, OHNE] = [uuid(11), uuid(12), uuid(13)] as [string, string, string];

  before(async () => {
    u = await starte(DB, true, []);
    anna = await h.konto("anna@example.at");
    for (const [id, n] of [[anna.id, "Anna"], [NAH, "Nah"], [FERN, "Fern"], [OHNE, "Ohne"]] as const) await h.profilEvent(id, n);
    await admin(`INSERT INTO matching.standort (user_id, ort_id) VALUES ('${NAH}', 2), ('${FERN}', 3)`, DB);
  });
  after(async () => { await u?.abbau(); });

  test("Kernel startet mit Fake-orte, Smoke grün", async () => {
    const s = await u.k.smoke();
    assert.ok(s.ok, JSON.stringify(s));
  });

  test("ohne eigenen Standort: kein Filter, entfernung null", async () => {
    const d = await h.deck(anna.cookie);
    assert.equal(d.karten.length, 3);
    assert.ok(d.karten.every((k) => k.entfernung === null));
  });

  test("PUT /api/matching/ort: Body streng, setzen, entfernen", async () => {
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: "x" }, anna.cookie)).status, 400);
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: 0 }, anna.cookie)).status, 400);
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: 1, x: 1 }, anna.cookie)).status, 400);
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: 1 }, anna.cookie)).status, 204);
    assert.equal((await h.deck(anna.cookie)).ortId, 1);
  });

  test("Umkreis: außerhalb raus, ohne Ort drin, nur Stufe, Reihenfolge nach Stufe", async () => {
    const d = await h.deck(anna.cookie);
    assert.deepEqual(d.karten.map((k) => [k.id, k.entfernung]), [[NAH, "<25"], [OHNE, null]]);
    assert.ok(!d.karten.some((k) => k.id === FERN));
    assert.ok(!JSON.stringify(d).match(/lat|lng|km\b/));
    assert.equal((await h.senden("PUT", "/api/matching/ort", { ortId: null }, anna.cookie)).status, 204);
    assert.equal((await h.deck(anna.cookie)).karten.length, 3, "ohne Standort wieder alle");
  });

  test("Export nennt den Standort", async () => {
    await h.senden("PUT", "/api/matching/ort", { ortId: 1 }, anna.cookie);
    const m = u.k.module.find((x) => x.manifest.name === "matching")!;
    const daten = await m.manifest.export!(anna.id, m.kontext) as { standort: { ortId: number } | null };
    assert.deepEqual(daten.standort, { ortId: 1 });
  });
});
