import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import board from "./index";

// Ersatz für profil: sendet profil.geaendert wie das echte Modul (gleiches Schema). Module importieren sich nie.
const profil = defineModul({
  name: "profil", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "profil.geaendert": z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) }) } },
});
// Ersatz für moderation: Port `gruende` und die Sperr-Events (gleiche Schemas wie das echte Modul).
const moderation = defineModul({
  name: "moderation", version: "0.1.0", zweck: "Test-Anbieter.", braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  ports: { gruende: { ein: z.object({}).strict(), aus: z.object({ gruende: z.array(z.string()) }).strict(), fn: () => ({ gruende: ["spam", "sonstiges"] }) } },
  events: { sendet: {
    "moderation.gesperrt": z.object({ id: z.uuid(), bis: z.iso.datetime({ offset: true }).nullable(), automatisch: z.boolean() }),
    "moderation.entsperrt": z.object({ id: z.uuid() }),
  } },
});

describe("board ohne DB", () => {
  test("Manifest gültig, Kernel lädt es mit und ohne moderation", async () => {
    assert.deepEqual(pruefeManifest(board), []);
    for (const mit of [[], [moderation]]) {
      const k = await ladeKernel({ manifeste: [board, profil, ...mit], tenant: { module: { board: {}, profil: {}, ...(mit.length ? { moderation: {} } : {}) } }, log: () => {} });
      assert.ok(k.module.some((m) => m.manifest.name === "board"));
      await k.stoppen();
    }
  });
  test("ohne profil startet der Kernel nicht, falsche Config auch nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [board], tenant: { module: { board: {} } }, log: () => {} }));
    await assert.rejects(ladeKernel({ manifeste: [board, profil], tenant: { module: { board: { kategorien: [] }, profil: {} } }, log: () => {} }));
    await assert.rejects(ladeKernel({ manifeste: [board, profil], tenant: { module: { board: { kategorien: ["Böse Taste"] }, profil: {} } }, log: () => {} }));
  });
  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_board_test";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("board gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const events: [string, any][] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Board-Events.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "board.antwort": async (d) => { events.push(["antwort", d]); },
      "board.gemeldet": async (d) => { events.push(["gemeldet", d]); },
    } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "board", "profil", "moderation", "hoerer"]);
    k = await ladeKernel({
      manifeste: [board, profil, moderation, hoerer], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, board: {}, profil: {}, moderation: {}, hoerer: {} } },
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
  type Konto = { id: string; cookie: string };
  async function konto(email: string): Promise<Konto> {
    await senden("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const modul = (name: string) => k.module.find((m) => m.manifest.name === name)!;
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;
  const warte = async (bis: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 150; i++) { await k.queue!.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(await bis(), "Zeitüberschreitung");
  };
  /** Wie das echte profil: Snapshot per Event. */
  async function snapshot(u: Konto, anzeigename: string, sichtbarkeit: "oeffentlich" | "angemeldet" | "privat" = "angemeldet") {
    const p = modul("profil");
    await p.kontext.db!.tx(null, (c) => p.kontext.events.senden(c, "profil.geaendert", { id: u.id, anzeigename, bildMedienId: null, sichtbarkeit }));
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM board.autoren WHERE user_id = '${u.id}' AND anzeigename = '${anzeigename}' AND sichtbarkeit = '${sichtbarkeit}'`) === 1);
  }
  const sperre = async (id: string, bis: string | null) => {
    const m = modul("moderation");
    await m.kontext.db!.tx(null, (c) => m.kontext.events.senden(c, "moderation.gesperrt", { id, bis, automatisch: false }));
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM board.sperren WHERE user_id = '${id}' AND ${bis === null ? "bis IS NULL" : `bis = '${bis}'::timestamptz`}`) === 1);
  };
  const neu = { kategorie: "biete", titel: "Fahrrad", text: "Gut erhalten", sichtbarkeit: "angemeldet" };

  let anna: Konto; let ben: Konto; let mod: Konto; let carl: Konto;
  let beitrag = "";

  test("Beitrag anlegen: 401 ohne Sitzung, 400 bei Kategorie, ohne Profil, zu kurzem Titel; sonst 201 und in der Liste", async () => {
    anna = await konto("anna@example.at"); ben = await konto("ben@example.at"); mod = await konto("mod@example.at"); carl = await konto("carl@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('moderation', '{board.moderieren}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${mod.id}', 'moderation')`, DB);
    assert.equal((await senden("POST", "/api/board", neu)).status, 401);
    assert.equal((await senden("POST", "/api/board", neu, anna.cookie)).status, 400, "noch kein Profil-Snapshot");
    await snapshot(anna, "Anna"); await snapshot(ben, "Ben"); await snapshot(mod, "Mod"); await snapshot(carl, "Carl", "privat");
    assert.equal((await senden("POST", "/api/board", { ...neu, kategorie: "waffen" }, anna.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/board", { ...neu, titel: "ab" }, anna.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/board", { ...neu, extra: 1 }, anna.cookie)).status, 400);
    const r = await senden("POST", "/api/board", neu, anna.cookie);
    assert.equal(r.status, 201);
    beitrag = (await r.json()).id;
    const l = await (await holen("/api/board", ben.cookie)).json();
    assert.equal(l.beitraege.length, 1);
    assert.equal(l.weiter, null);
    assert.deepEqual(l.kategorien, ["suche", "biete", "verschenke", "treffen"]);
    assert.deepEqual(l.beitraege[0].autor, { id: anna.id, anzeigename: "Anna", bildMedienId: null });
    assert.equal(l.beitraege[0].mein, false);
    assert.equal((await (await holen("/api/board", anna.cookie)).json()).beitraege[0].mein, true);
  });

  test("Gast sieht nur öffentliche Beiträge ohne Autor-ID; angemeldete Beiträge sind für Gäste 404; privates Profil bleibt namenlos", async () => {
    assert.equal((await senden("POST", "/api/board", { ...neu, titel: "Gratis Sofa", sichtbarkeit: "oeffentlich", zustimmung: true }, ben.cookie)).status, 201);
    const g = await (await holen("/api/board")).json();
    assert.deepEqual(g.beitraege.map((b: { titel: string }) => b.titel), ["Gratis Sofa"]);
    assert.ok(!("id" in g.beitraege[0].autor), "keine Autor-ID für Gäste");
    assert.equal(g.beitraege[0].autor.anzeigename, null, "Profil von Ben ist nur für Angemeldete sichtbar");
    assert.equal((await holen(`/api/board/${beitrag}`)).status, 404);
    assert.equal((await holen(`/api/board/${beitrag}`, ben.cookie)).status, 200);
    assert.equal((await holen("/api/board/kein-uuid")).status, 404);
    assert.equal((await holen("/api/board?kategorie=Boese")).status, 400);
    await senden("POST", "/api/board", { ...neu, titel: "Von Carl" }, carl.cookie);
    const l = await (await holen("/api/board", ben.cookie)).json();
    assert.equal(l.beitraege.find((b: { titel: string }) => b.titel === "Von Carl").autor.anzeigename, null, "privates Profil");
    assert.equal((await (await holen("/api/board?kategorie=suche", ben.cookie)).json()).beitraege.length, 0);
  });

  test("öffentlich braucht einmalig die Zustimmung", async () => {
    const o = { ...neu, titel: "Öffentlich", sichtbarkeit: "oeffentlich" };
    const r = await senden("POST", "/api/board", o, anna.cookie);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).fehler.details.code, "zustimmung_noetig");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.zustimmungen WHERE user_id = '${anna.id}'`), 0);
    assert.equal((await senden("POST", "/api/board", { ...o, zustimmung: true }, anna.cookie)).status, 201);
    assert.equal((await senden("POST", "/api/board", o, anna.cookie)).status, 201, "danach ohne erneute Zustimmung");
  });

  test("abgelaufene Beiträge fehlen in Liste und Einzelabruf", async () => {
    const r = await (await senden("POST", "/api/board", { ...neu, titel: "Alt" }, anna.cookie)).json();
    await admin(`UPDATE board.beitraege SET laeuft_ab = now() - interval '1 minute' WHERE id = '${r.id}'`, DB);
    assert.equal((await holen(`/api/board/${r.id}`, ben.cookie)).status, 404);
    assert.equal((await holen(`/api/board/${r.id}`, anna.cookie)).status, 404);
    assert.ok(!(await (await holen("/api/board?limit=50", ben.cookie)).json()).beitraege.some((b: { id: string }) => b.id === r.id));
    assert.equal((await senden("POST", `/api/board/${r.id}/antwort`, { text: "Noch da?" }, ben.cookie)).status, 404);
    const laeuft = await admin(`SELECT (laeuft_ab > now() + interval '13 days 23 hours') AS ok FROM board.beitraege WHERE id = '${beitrag}'`, DB);
    assert.equal(laeuft.rows[0].ok, true, "Laufzeit 14 Tage aus der Config");
    await admin(`DELETE FROM board.beitraege WHERE id = '${r.id}'`, DB);
  });

  test("Keyset: 25 Beiträge in zwei Seiten ohne Lücke und Dublette, kaputter Cursor 400", async () => {
    await admin(`DELETE FROM board.beitraege`, DB);
    await admin(`INSERT INTO board.beitraege (user_id, kategorie, titel, text, sichtbarkeit, laeuft_ab, erstellt)
      SELECT '${anna.id}', 'biete', 'Beitrag ' || g, 'x', 'angemeldet', now() + interval '1 day',
             timestamptz '2026-01-01 00:00:00' + ((g / 5) || ' seconds')::interval + (g * interval '1 microsecond')
        FROM generate_series(1, 25) g`, DB);
    const ids: string[] = [];
    let vor: string | null = null;
    let seiten = 0;
    do {
      const r = await (await holen(`/api/board?limit=10${vor ? `&vor=${vor}` : ""}`, ben.cookie)).json();
      ids.push(...r.beitraege.map((b: { id: string }) => b.id));
      vor = r.weiter; seiten++;
    } while (vor);
    assert.equal(seiten, 3);
    assert.equal(ids.length, 25);
    assert.equal(new Set(ids).size, 25);
    assert.equal((await holen("/api/board?vor=%25%25kaputt", ben.cookie)).status, 400);
    assert.equal((await holen(`/api/board?vor=${Buffer.from("2026-01-01|x").toString("base64url")}`, ben.cookie)).status, 400);
    assert.equal((await holen("/api/board?limit=51", ben.cookie)).status, 400);
    await admin(`DELETE FROM board.beitraege`, DB);
  });

  test("Antwort: 201, board.antwort an den Autor, auf eigenen Beitrag kein Event, Detail zeigt Antworten", async () => {
    beitrag = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    events.length = 0;
    assert.equal((await senden("POST", `/api/board/${beitrag}/antwort`, { text: "Hallo" })).status, 401);
    assert.equal((await senden("POST", `/api/board/${beitrag}/antwort`, { text: " " }, ben.cookie)).status, 400);
    assert.equal((await senden("POST", `/api/board/${U(9)}/antwort`, { text: "Hallo" }, ben.cookie)).status, 404);
    const r = await senden("POST", `/api/board/${beitrag}/antwort`, { text: "Noch zu haben?" }, ben.cookie);
    assert.equal(r.status, 201);
    const antwortId = (await r.json()).id;
    await warte(() => events.length === 1);
    assert.deepEqual(events[0], ["antwort", { beitragId: beitrag, antwortId, von: ben.id, an: anna.id }]);
    assert.equal((await senden("POST", `/api/board/${beitrag}/antwort`, { text: "Ja, noch da" }, anna.cookie)).status, 201);
    await k.queue!.verteilen(); await new Promise((r) => setTimeout(r, 1500));
    assert.equal(events.length, 1, "Antwort auf den eigenen Beitrag sendet nichts");
    const d = await (await holen(`/api/board/${beitrag}`, ben.cookie)).json();
    assert.deepEqual(d.antworten.map((a: { text: string; mein: boolean }) => [a.text, a.mein]), [["Noch zu haben?", true], ["Ja, noch da", false]]);
    assert.equal(d.antworten.length, 2);
  });

  test("Löschen: fremd 403, eigen 204 mit Antworten; Moderator braucht Grund (400), dann 204 mit Audit; Antwort löschen ebenso", async () => {
    assert.equal((await senden("DELETE", `/api/board/${beitrag}`)).status, 401);
    assert.equal((await senden("DELETE", `/api/board/${beitrag}`, undefined, ben.cookie)).status, 403, "fremden Beitrag löschen");
    assert.equal((await senden("DELETE", `/api/board/${U(9)}`, undefined, ben.cookie)).status, 404);
    const d = await (await holen(`/api/board/${beitrag}`, ben.cookie)).json();
    const meine = d.antworten.find((a: { mein: boolean }) => !a.mein).id;
    assert.equal((await senden("DELETE", `/api/board/antwort/${meine}`, undefined, ben.cookie)).status, 403);
    assert.equal((await senden("DELETE", `/api/board/antwort/${meine}`, undefined, mod.cookie)).status, 400, "Moderator ohne Grund");
    assert.equal((await senden("DELETE", `/api/board/antwort/${meine}?grund=Beleidigung`, undefined, mod.cookie)).status, 204);

    assert.equal((await senden("DELETE", `/api/board/${beitrag}`, undefined, mod.cookie)).status, 400);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.beitraege WHERE id = '${beitrag}'`), 1);
    assert.equal((await senden("DELETE", `/api/board/${beitrag}?grund=Spam`, undefined, mod.cookie)).status, 204);
    const audit = (await admin(`SELECT aktion, ziel, grund, akteur FROM kernel.audit WHERE modul = 'board' ORDER BY id`, DB)).rows;
    assert.deepEqual(audit.map((a) => [a.aktion, a.grund, a.akteur]), [["antwort_entfernt", "Beleidigung", mod.id], ["beitrag_entfernt", "Spam", mod.id]]);

    const e = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    await senden("POST", `/api/board/${e}/antwort`, { text: "Hi" }, ben.cookie);
    assert.equal((await senden("DELETE", `/api/board/${e}`, undefined, anna.cookie)).status, 204);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM board.antworten"), 0, "Antworten per Cascade");
  });

  test("Drosselung: der 11. Beitrag in einer Stunde ist 429, Antworten ab 30", async () => {
    await admin(`INSERT INTO board.beitraege (user_id, kategorie, titel, text, sichtbarkeit, laeuft_ab)
      SELECT '${ben.id}', 'biete', 'Titel ' || g, 'x', 'angemeldet', now() + interval '1 day' FROM generate_series(1, 9) g`, DB);
    assert.equal((await senden("POST", "/api/board", neu, ben.cookie)).status, 201, "der 10.");
    assert.equal((await senden("POST", "/api/board", neu, ben.cookie)).status, 429);
    const id = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    await admin(`INSERT INTO board.antworten (beitrag_id, user_id, text) SELECT '${id}', '${ben.id}', 'x' FROM generate_series(1, 30)`, DB);
    assert.equal((await senden("POST", `/api/board/${id}/antwort`, { text: "noch eine" }, ben.cookie)).status, 429);
    await admin(`DELETE FROM board.beitraege`, DB);
  });

  test("Sperre: Posten 403 und Beiträge verschwinden; abgelaufenes bis erlaubt wieder; entsperrt erlaubt", async () => {
    const id = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    await sperre(anna.id, null);
    assert.equal((await senden("POST", "/api/board", neu, anna.cookie)).status, 403);
    assert.equal((await senden("POST", `/api/board/${id}/antwort`, { text: "x" }, anna.cookie)).status, 403);
    assert.equal((await holen(`/api/board/${id}`, ben.cookie)).status, 404);
    assert.ok(!(await (await holen("/api/board", ben.cookie)).json()).beitraege.some((b: { id: string }) => b.id === id));
    assert.equal((await senden("POST", `/api/board/${id}/antwort`, { text: "x" }, ben.cookie)).status, 404);

    await sperre(anna.id, new Date(Date.now() - 60_000).toISOString());
    assert.equal((await senden("POST", "/api/board", neu, anna.cookie)).status, 201, "bis liegt in der Vergangenheit");
    assert.equal((await holen(`/api/board/${id}`, ben.cookie)).status, 200);

    await sperre(anna.id, new Date(Date.now() + 3_600_000).toISOString());
    assert.equal((await senden("POST", "/api/board", neu, anna.cookie)).status, 403);
    const m = modul("moderation");
    await m.kontext.db!.tx(null, (c) => m.kontext.events.senden(c, "moderation.entsperrt", { id: anna.id }));
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM board.sperren WHERE user_id = '${anna.id}'`) === 0);
    assert.equal((await senden("POST", "/api/board", neu, anna.cookie)).status, 201);
    await admin(`DELETE FROM board.beitraege`, DB);
  });

  test("Melden: Event board.gemeldet, sich selbst 400, unbekannter Grund 400, Antwort als Ziel, fremde Antwort 404", async () => {
    const id = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    const antwort = (await (await senden("POST", `/api/board/${id}/antwort`, { text: "Kauf bei mir" }, ben.cookie)).json()).id;
    events.length = 0;
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam" })).status, 401);
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam" }, anna.cookie)).status, 400, "sich selbst");
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "langweilig" }, ben.cookie)).status, 400);
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam", antwortId: U(9) }, ben.cookie)).status, 404);
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam", antwortId: antwort }, ben.cookie)).status, 400, "eigene Antwort melden");
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam", antwortId: antwort }, anna.cookie)).status, 202);
    assert.equal((await senden("POST", `/api/board/${id}/melden`, { grund: "spam", text: "Werbung" }, ben.cookie)).status, 202);
    const gemeldet = () => events.filter((e) => e[0] === "gemeldet");
    await warte(() => gemeldet().length === 2);
    assert.deepEqual(gemeldet().map((e) => e[1]).sort((a, b) => String(a.antwortId).localeCompare(String(b.antwortId))), [
      { melderId: ben.id, gemeldetId: anna.id, beitragId: id, antwortId: null, grund: "spam", text: "Werbung" },
      { melderId: anna.id, gemeldetId: ben.id, beitragId: id, antwortId: antwort, grund: "spam", text: "" },
    ].sort((a, b) => String(a.antwortId).localeCompare(String(b.antwortId))));
    await admin(`DELETE FROM board.beitraege`, DB);
  });

  test("DSGVO: export liefert das Eigene, loeschen und konto.geloescht entfernen alles, doppelt idempotent", async () => {
    await senden("POST", "/api/board", { ...neu, titel: "Meins", sichtbarkeit: "oeffentlich", zustimmung: true }, ben.cookie);
    const fremd = (await (await senden("POST", "/api/board", neu, anna.cookie)).json()).id;
    await senden("POST", `/api/board/${fremd}/antwort`, { text: "Von Ben" }, ben.cookie);
    const mein = (await admin(`SELECT id FROM board.beitraege WHERE user_id = '${ben.id}' ORDER BY erstellt LIMIT 1`, DB)).rows[0].id;
    await senden("POST", `/api/board/${mein}/antwort`, { text: "Von Anna" }, anna.cookie);
    const m = modul("board");
    const e = await m.manifest.export!(ben.id, m.kontext) as { beitraege: { titel: string }[]; antworten: { text: string }[]; zustimmung: unknown };
    assert.ok(e.beitraege.some((b) => b.titel === "Meins"));
    assert.deepEqual(e.antworten.map((a) => a.text), ["Von Ben"]);
    assert.ok(e.zustimmung);
    await sperre(ben.id, null);

    await m.manifest.loeschen!(ben.id, m.kontext);
    await m.manifest.loeschen!(ben.id, m.kontext);
    for (const tab of ["beitraege", "antworten", "autoren", "sperren", "zustimmungen"]) {
      assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.${tab} WHERE user_id = '${ben.id}'`), 0, tab);
    }
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.antworten WHERE text = 'Von Anna'`), 0, "fremde Antwort unter gelöschtem Beitrag");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.beitraege WHERE id = '${fremd}'`), 1);

    const konto = modul("konto");
    await konto.manifest.loeschen!(anna.id, konto.kontext);
    await k.queue!.verteilen();
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM board.autoren WHERE user_id = '${anna.id}'`) === 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM board.beitraege WHERE user_id = '${anna.id}'`), 0);
  });

  test("Smoke grün, FK-Index vollständig, Schema nur board", async () => {
    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try {
      assert.deepEqual(await fkOhneIndex(c, ["board"]), []);
      const { rows } = await c.query("SELECT table_schema FROM information_schema.tables WHERE table_name IN ('beitraege','antworten','autoren','sperren','zustimmungen') AND table_schema NOT IN ('information_schema','pg_catalog')");
      assert.ok(rows.every((r) => r.table_schema === "board"));
    } finally { await c.end(); }
  });
});

describe("board ohne moderation", { skip }, () => {
  test("Melden ist 404", async () => {
    const t = await testDb("modul_board_ohne_test", ["konto", "board", "profil"]);
    const k = await ladeKernel({
      manifeste: [board, profil], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, board: {}, profil: {} } },
    });
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    const url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    try {
      const f = (m: string, p: string, body?: unknown, cookie?: string) => fetch(url + p, { method: m, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      await f("POST", "/api/konto/registrieren", { email: "x@example.at", passwort: "langes-passwort-1" });
      const a = await f("POST", "/api/konto/anmelden", { email: "x@example.at", passwort: "langes-passwort-1" });
      const cookie = a.headers.get("set-cookie")!.split(";")[0]!;
      const r = await f("POST", `/api/board/${U(1)}/melden`, { grund: "spam" }, cookie);
      assert.equal(r.status, 404);
    } finally {
      await host.stoppen(); await k.stoppen(); await t.abraeumen();
    }
  });
});
