import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { Client } from "pg";
import { z } from "zod";
import chat from "./index";

describe("chat ohne DB", () => {
  test("Manifest gültig, Kernel lädt es mit profil, ohne moderation und medien", async () => {
    assert.deepEqual(pruefeManifest(chat), []);
    const k = await ladeKernel({ manifeste: [profil, chat], tenant: { module: { profil: {}, chat: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "chat"));
    await k.stoppen();
  });

  test("ohne profil startet der Kernel nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [chat], tenant: { module: { chat: {} } }, log: () => {} }));
  });

  test("Config: gruppen ohne maxTeilnehmer oder mit weniger als 3 → Kernel startet nicht", async () => {
    for (const gruppen of [{}, { maxTeilnehmer: 2 }, { maxTeilnehmer: 5, x: 1 }]) {
      await assert.rejects(ladeKernel({ manifeste: [profil, chat], tenant: { module: { profil: {}, chat: { gruppen } } }, log: () => {} }));
    }
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

/** Liest SSE-Blöcke aus einer fetch-Antwort (wie benachrichtigungen.test.ts). */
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
const block = (b: string): { event?: string; daten?: any } => JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? "{}");

/** Ersatz für profil: chat importiert kein anderes Modul, braucht es aber zum Start (und hört auf sein Event). */
const profil = defineModul({
  name: "profil", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "profil.geaendert": z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.string() }) } },
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_chat_test";
const UNBEKANNT = "00000000-0000-4000-8000-000000000000";

describe("chat gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const gesendet: any[] = [];
  const gemeldet: any[] = [];
  // Ersatz für benachrichtigungen und moderation: hört auf die Events von chat.
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Chat-Events.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "chat.nachricht_gesendet": async (d) => { gesendet.push(d); }, "chat.gemeldet": async (d) => { gemeldet.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "profil", "chat", "hoerer"]);
    k = await ladeKernel({
      manifeste: [profil, chat, hoerer],
      log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, profil: {}, chat: { gruppen: { maxTeilnehmer: 3 } }, hoerer: {} } },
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
  type K = { id: string; cookie: string };
  async function konto(email: string): Promise<K> {
    await senden("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const warte = async (bis: () => boolean | Promise<boolean>) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !(await bis()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await bis(), "Zeitüberschreitung");
  };
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;
  const m = () => k.module.find((x) => x.manifest.name === "chat")!;
  const hoere = (name: string, daten: unknown) => m().manifest.events!.hoert![name]!(daten, m().kontext);
  const person = (u: K, anzeigename: string, sichtbarkeit = "angemeldet") => hoere("profil.geaendert", { id: u.id, anzeigename, bildMedienId: null, sichtbarkeit });
  const anlegen = (u: K, mit: string[], titel?: string) => senden("POST", "/api/chat/unterhaltungen", { mit, ...(titel ? { titel } : {}) }, u.cookie);
  const schreiben = (u: K, uid: string, body: unknown) => senden("POST", `/api/chat/${uid}/nachrichten`, body, u.cookie);

  let anna: K, ben: K, carl: K, dora: K, mod: K;
  let ab = ""; // Unterhaltung anna <-> ben

  test("Anlegen: Sitzung nötig, Direkt gibt dieselbe zurück, sich selbst 400, unbekannt und privat 404", async () => {
    anna = await konto("anna@example.at");
    ben = await konto("ben@example.at");
    carl = await konto("carl@example.at");
    dora = await konto("dora@example.at");
    mod = await konto("mod@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('moderation', '{chat.moderieren}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${mod.id}', 'moderation')`, DB);
    await person(anna, "Anna"); await person(ben, "Ben"); await person(carl, "Carl"); await person(dora, "Dora", "privat");
    await person(mod, "Mod", "oeffentlich");

    assert.equal((await senden("POST", "/api/chat/unterhaltungen", { mit: [ben.id] })).status, 401);
    assert.equal((await anlegen(anna, [anna.id])).status, 400);
    assert.equal((await anlegen(anna, [UNBEKANNT])).status, 404);
    assert.equal((await anlegen(anna, [dora.id])).status, 404, "privat sieht aus wie unbekannt");
    assert.equal((await anlegen(anna, [])).status, 400);
    const a = await anlegen(anna, [ben.id]);
    assert.equal(a.status, 201);
    ab = (await a.json()).id;
    const b = await anlegen(ben, [anna.id]);
    assert.equal(b.status, 200, "gleiches Paar, andere Richtung");
    assert.equal((await b.json()).id, ab);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM chat.unterhaltungen"), 1);
  });

  test("Gruppen: nur mit Config, höchstens maxTeilnehmer", async () => {
    assert.equal((await anlegen(anna, [ben.id, carl.id, mod.id])).status, 400, "vier Teilnehmer bei max. 3");
    const g = await anlegen(anna, [ben.id, carl.id], "Wochenende");
    assert.equal(g.status, 201);
    assert.equal((await g.json()).art, "gruppe");
    assert.equal((await anlegen(anna, [ben.id, dora.id])).status, 404);
    // Ohne Gruppen-Config (zweiter Kernel auf derselben DB): mehrere `mit` → 400.
    const k2 = await ladeKernel({
      manifeste: [profil, chat], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, profil: {}, chat: {} } },
    });
    const h2 = erstelleHost({ router: k2.router, log: () => {}, authentifiziere: k2.authentifiziere });
    try {
      const u2 = `http://127.0.0.1:${(await h2.starten(0)).port}`;
      const r = await fetch(u2 + "/api/chat/unterhaltungen", { method: "POST", headers: { "content-type": "application/json", cookie: anna.cookie }, body: JSON.stringify({ mit: [ben.id, carl.id] }) });
      assert.equal(r.status, 400);
    } finally { await h2.stoppen(); await k2.stoppen(); }
  });

  test("Senden: Validierung, Event je Empfänger ohne Inhalt, Liste mit Snapshot und letzter Nachricht", async () => {
    assert.equal((await senden("POST", `/api/chat/${ab}/nachrichten`, { inhalt: "x" })).status, 401);
    assert.equal((await schreiben(anna, ab, {})).status, 400);
    assert.equal((await schreiben(anna, ab, { inhalt: "   " })).status, 400);
    assert.equal((await schreiben(anna, ab, { inhalt: "x".repeat(10_001) })).status, 400);
    assert.equal((await schreiben(anna, ab, { inhalt: "x", extra: 1 })).status, 400);
    assert.equal((await schreiben(anna, "kein-uuid", { inhalt: "x" })).status, 404);
    const r = await schreiben(anna, ab, { inhalt: "  Hallo Ben  " });
    assert.equal(r.status, 201);
    const n = await r.json();
    assert.equal(n.inhalt, "Hallo Ben");
    assert.equal(n.absenderId, anna.id);
    assert.equal((await schreiben(ben, ab, { inhalt: "x".repeat(10_000) })).status, 201, "genau 10 000 Zeichen gehen");
    await warte(() => gesendet.length >= 2);
    assert.deepEqual(gesendet[0], { unterhaltungId: ab, nachrichtId: n.id, absenderId: anna.id, empfaengerId: ben.id });
    assert.ok(gesendet.every((e) => !("inhalt" in e) && e.empfaengerId !== e.absenderId));

    const l = await (await holen("/api/chat/unterhaltungen", anna.cookie)).json();
    const u = l.unterhaltungen.find((x: any) => x.id === ab);
    assert.deepEqual(u.teilnehmer.map((x: any) => x.anzeigename).sort(), ["Anna", "Ben"]);
    assert.equal(u.letzteNachricht.absenderId, ben.id);
    assert.equal(l.unterhaltungen.length, 2, "Direkt und Gruppe");
    assert.equal((await holen("/api/chat/unterhaltungen")).status, 401);
  });

  test("Nicht-Teilnehmer liest nichts, schreibt nichts, meldet nichts, verlässt nichts", async () => {
    const id = (await (await schreiben(anna, ab, { inhalt: "geheim" })).json()).id;
    assert.equal((await holen(`/api/chat/${ab}/nachrichten`, carl.cookie)).status, 404);
    assert.equal((await schreiben(carl, ab, { inhalt: "x" })).status, 404);
    assert.equal((await senden("POST", `/api/chat/nachrichten/${id}/melden`, { grund: "spam" }, carl.cookie)).status, 404);
    assert.equal((await senden("DELETE", `/api/chat/${ab}/teilnahme`, undefined, carl.cookie)).status, 404);
    assert.equal((await senden("DELETE", `/api/chat/nachrichten/${id}`, undefined, carl.cookie)).status, 404);
    assert.equal((await holen(`/api/chat/${UNBEKANNT}/nachrichten`, carl.cookie)).status, 404, "unbekannt sieht gleich aus");
    const l = await (await holen("/api/chat/unterhaltungen", dora.cookie)).json();
    assert.deepEqual(l, { unterhaltungen: [] });
    assert.ok(!JSON.stringify(await (await holen("/api/chat/unterhaltungen", carl.cookie)).json()).includes("geheim"));
  });

  test("Keyset: 120 Nachrichten in Seiten 50/50/20, ohne Lücke und Dublette, auch bei gleichen Zeitstempeln; kaputter Cursor 400", async () => {
    const c = await (await anlegen(carl, [mod.id])).json();
    // Drei Nachrichten teilen sich jeweils denselben Zeitstempel: der Tie-Break über die id muss tragen.
    await admin(`INSERT INTO chat.nachrichten (unterhaltung_id, absender_id, inhalt, gesendet)
      SELECT '${c.id}', '${carl.id}', 'm' || i, timestamptz '2026-01-01 10:00:00.123456+00' + (i / 3) * interval '1 second' FROM generate_series(1, 120) i`, DB);
    const erwartet = (await admin(`SELECT id FROM chat.nachrichten WHERE unterhaltung_id = '${c.id}' ORDER BY gesendet, id`, DB)).rows.map((r) => r.id);
    const seiten: string[][] = [];
    let vor: string | null = null;
    do {
      const r: any = await (await holen(`/api/chat/${c.id}/nachrichten${vor ? `?vor=${encodeURIComponent(vor)}` : ""}`, mod.cookie)).json();
      seiten.unshift(r.nachrichten.map((n: any) => n.id));
      vor = r.naechster;
    } while (vor);
    assert.deepEqual(seiten.map((s) => s.length), [20, 50, 50]);
    assert.deepEqual(seiten.flat(), erwartet);
    for (const cursor of ["x", "!!!", Buffer.from("2026-01-01|abc").toString("base64url"), Buffer.from(`2026-01-01T00:00:00.000000Z|${UNBEKANNT}|x`).toString("base64url")]) {
      assert.equal((await holen(`/api/chat/${c.id}/nachrichten?vor=${cursor}`, mod.cookie)).status, 400, cursor);
    }
    assert.equal((await holen(`/api/chat/${c.id}/nachrichten?foo=1`, mod.cookie)).status, 400);
  });

  test("Gesperrter Nutzer kann nicht senden und nichts anlegen; abgelaufen und aufgehoben gilt nicht; doppelt zugestellt gleich", async () => {
    const sperre = (bis: string | null) => hoere("moderation.gesperrt", { id: ben.id, bis, automatisch: false });
    await sperre(null);
    await sperre(null);
    assert.equal((await schreiben(ben, ab, { inhalt: "x" })).status, 403);
    assert.equal((await anlegen(ben, [carl.id])).status, 403);
    assert.equal((await holen(`/api/chat/${ab}/nachrichten`, ben.cookie)).status, 200, "Lesen bleibt");
    assert.equal((await schreiben(anna, ab, { inhalt: "an Gesperrten" })).status, 201, "andere dürfen ihm schreiben");
    await sperre("2020-01-01T00:00:00.000Z");
    assert.equal((await schreiben(ben, ab, { inhalt: "abgelaufen" })).status, 201);
    await sperre(new Date(Date.now() + 3_600_000).toISOString());
    assert.equal((await schreiben(ben, ab, { inhalt: "x" })).status, 403);
    await sperre(null);
    await hoere("moderation.entsperrt", { id: ben.id });
    await hoere("moderation.entsperrt", { id: ben.id });
    assert.equal((await schreiben(ben, ab, { inhalt: "wieder da" })).status, 201);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM chat.sperren"), 0);
  });

  test("Löschen: eigene Nachricht ohne Inhalt in der Liste, fremde 404; Verlassen: Senden 409, letzter weg löscht alles", async () => {
    const id = (await (await schreiben(anna, ab, { inhalt: "wird gelöscht" })).json()).id;
    assert.equal((await senden("DELETE", `/api/chat/nachrichten/${id}`, undefined, ben.cookie)).status, 404);
    assert.equal((await senden("DELETE", `/api/chat/nachrichten/${id}`, undefined, anna.cookie)).status, 204);
    assert.equal((await senden("DELETE", `/api/chat/nachrichten/${id}`, undefined, anna.cookie)).status, 204, "zweimal egal");
    const s = (await (await holen(`/api/chat/${ab}/nachrichten`, anna.cookie)).json()).nachrichten.find((n: any) => n.id === id);
    assert.deepEqual([s.inhalt, s.geloescht], [null, true]);
    assert.equal((await senden("DELETE", `/api/chat/nachrichten/${UNBEKANNT}`, undefined, anna.cookie)).status, 404);

    const x = (await (await anlegen(carl, [anna.id])).json()).id;
    assert.equal((await schreiben(carl, x, { inhalt: "hi" })).status, 201);
    assert.equal((await senden("DELETE", `/api/chat/${x}/teilnahme`, undefined, anna.cookie)).status, 204);
    assert.equal((await schreiben(carl, x, { inhalt: "hallo?" })).status, 409);
    assert.equal((await holen(`/api/chat/${x}/nachrichten`, anna.cookie)).status, 404, "Ausgetretene lesen nichts mehr");
    assert.equal((await senden("DELETE", `/api/chat/${x}/teilnahme`, undefined, carl.cookie)).status, 204);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM chat.unterhaltungen WHERE id = '${x}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM chat.nachrichten WHERE unterhaltung_id = '${x}'`), 0);
  });

  test("Melden: Notiz statt Inhalt im Event, eigene 400; Moderation liest nur Gemeldetes (Audit), entfernt mit Grund", async () => {
    const n = await (await schreiben(anna, ab, { inhalt: "beleidigend" })).json();
    const harmlos = await (await schreiben(anna, ab, { inhalt: "harmlos" })).json();
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/melden`, { grund: "spam" }, anna.cookie)).status, 400, "eigene");
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/melden`, { grund: "Böse" }, ben.cookie)).status, 400);
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/melden`, { grund: "belaestigung", text: "  ist beleidigend  " }, ben.cookie)).status, 202);
    await warte(() => gemeldet.length >= 1);
    assert.deepEqual(gemeldet[0], { nachrichtId: n.id, unterhaltungId: ab, melderId: ben.id, gemeldetId: anna.id, grund: "belaestigung", text: "ist beleidigend" });
    assert.ok(!("inhalt" in gemeldet[0]), "kein Nachrichteninhalt im Event");

    assert.equal((await holen(`/api/chat/nachrichten/${n.id}`, ben.cookie)).status, 403, "ohne Recht");
    assert.equal((await holen(`/api/chat/nachrichten/${n.id}`)).status, 401);
    const g = await holen(`/api/chat/nachrichten/${n.id}`, mod.cookie);
    assert.equal(g.status, 200);
    assert.equal((await g.json()).inhalt, "beleidigend");
    assert.equal((await holen(`/api/chat/nachrichten/${harmlos.id}`, mod.cookie)).status, 404, "nicht gemeldet");
    assert.equal((await senden("POST", `/api/chat/nachrichten/${harmlos.id}/entfernen`, { grund: "x" }, mod.cookie)).status, 404);
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/entfernen`, { grund: "x" }, ben.cookie)).status, 403);
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/entfernen`, {}, mod.cookie)).status, 400, "Grund Pflicht");
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/entfernen`, { grund: "Beleidigung" }, mod.cookie)).status, 204);
    const audit = (await admin("SELECT akteur, aktion, ziel, grund FROM kernel.audit WHERE modul = 'chat' ORDER BY id", DB)).rows;
    assert.deepEqual(audit, [
      { akteur: mod.id, aktion: "gemeldete_gelesen", ziel: n.id, grund: null },
      { akteur: mod.id, aktion: "nachricht_entfernt", ziel: n.id, grund: "Beleidigung" },
    ]);
    const s = (await (await holen(`/api/chat/${ab}/nachrichten`, ben.cookie)).json()).nachrichten.find((x: any) => x.id === n.id);
    assert.deepEqual([s.inhalt, s.geloescht], [null, true]);
    assert.equal((await senden("POST", `/api/chat/nachrichten/${n.id}/melden`, { grund: "spam" }, ben.cookie)).status, 404, "gelöschte nicht mehr meldbar");
  });

  test("Bilder: eigenes bekanntes Medium geht, fremdes oder unbekanntes 400; medien.geloescht leert den Verweis", async () => {
    const eins = "11111111-1111-4111-8111-111111111111";
    const fremd = "33333333-3333-4333-8333-333333333333";
    await hoere("medien.hochgeladen", { id: eins, besitzer: anna.id, varianten: ["klein", "gross"] });
    await hoere("medien.hochgeladen", { id: eins, besitzer: anna.id, varianten: ["klein", "gross"] });
    await hoere("medien.hochgeladen", { id: fremd, besitzer: ben.id, varianten: ["klein"] });
    assert.equal((await schreiben(anna, ab, { medienId: fremd })).status, 400);
    assert.equal((await schreiben(anna, ab, { medienId: UNBEKANNT })).status, 400);
    const r = await schreiben(anna, ab, { medienId: eins });
    assert.equal(r.status, 201);
    const n = await r.json();
    assert.deepEqual(n.bild, { id: eins, varianten: { klein: `/medien/${eins}/klein`, gross: `/medien/${eins}/gross` } });
    assert.equal(n.inhalt, null);
    await hoere("medien.geloescht", { id: eins, besitzer: anna.id });
    await hoere("medien.geloescht", { id: eins, besitzer: anna.id });
    const s = (await (await holen(`/api/chat/${ab}/nachrichten`, ben.cookie)).json()).nachrichten.find((x: any) => x.id === n.id);
    assert.deepEqual([s.medienId, s.bild, s.geloescht], [null, null, true], "reine Bildnachricht wird zur gelöschten");
  });

  test("Echtzeit: nur Teilnehmer bekommen chat.nachricht (auch eigene Tabs), nach dem Commit; Löschen geht auch live", async () => {
    const a = leser(await holen("/api/kernel/echtzeit", anna.cookie));
    const c = leser(await holen("/api/kernel/echtzeit", carl.cookie));
    const naechstes = async (l: ReturnType<typeof leser>) => { for (;;) { const x = block(await l.naechster()); if (x.event) return x; } };
    try {
      const n = await (await schreiben(ben, ab, { inhalt: "live" })).json();
      const e = await naechstes(a);
      assert.equal(e.event, "chat.nachricht");
      assert.equal(e.daten.unterhaltungId, ab);
      assert.equal(e.daten.nachricht.inhalt, "live");
      assert.equal(await zahl(`SELECT count(*)::int AS n FROM chat.nachrichten WHERE id = '${n.id}'`), 1, "schon committed");
      await assert.rejects(naechstes(c), /Timeout|kein Block/, "carl ist nicht in der Unterhaltung");
      await senden("DELETE", `/api/chat/nachrichten/${n.id}`, undefined, ben.cookie);
      assert.deepEqual(await naechstes(a), { event: "chat.geloescht", daten: { unterhaltungId: ab, nachrichtId: n.id } });
    } finally {
      await a.zu().catch(() => {});
      await c.zu().catch(() => {});
    }
  });

  test("Senden höchstens 20 in 10 s je Person: die 21. gibt 429", async () => {
    const emil = await konto("emil@example.at");
    await person(emil, "Emil");
    const id = (await (await anlegen(emil, [anna.id])).json()).id;
    const alle: number[] = [];
    for (let i = 0; i < 21; i++) alle.push((await schreiben(emil, id, { inhalt: `n${i}` })).status);
    assert.deepEqual(alle, [...Array(20).fill(201), 429]);
  });

  test("Senden-Grenze hält auch bei 25 gleichzeitigen Sendungen: genau 20 gehen durch", async () => {
    const fritz = await konto("fritz@example.at");
    await person(fritz, "Fritz");
    const id = (await (await anlegen(fritz, [anna.id])).json()).id;
    const alle = await Promise.all([...Array(25)].map((_, i) => schreiben(fritz, id, { inhalt: `p${i}` }).then((r) => r.status)));
    assert.deepEqual([alle.filter((x) => x === 201).length, alle.filter((x) => x === 429).length], [20, 5]);
  });

  test("DSGVO: Export nur Eigenes; konto.geloescht und loeschen entfernen alles, zweimal ohne Fehler", async () => {
    const e: any = await m().manifest.export!(anna.id, m().kontext);
    assert.ok(e.nachrichten.length > 0 && e.nachrichten.every((n: any) => typeof n.unterhaltungId === "string"));
    assert.ok(e.nachrichten.every((n: any) => n.inhalt === null || typeof n.inhalt === "string") && !JSON.stringify(e).includes(ben.id), "keine fremden Personendaten");
    await hoere("moderation.gesperrt", { id: anna.id, bis: null, automatisch: false });
    await hoere("konto.geloescht", { id: anna.id });
    await m().manifest.loeschen!(anna.id, m().kontext);
    for (const tabelle of ["nachrichten WHERE absender_id", "teilnehmer WHERE user_id", "sperren WHERE user_id", "personen WHERE user_id", "bilder WHERE besitzer"]) {
      assert.equal(await zahl(`SELECT count(*)::int AS n FROM chat.${tabelle} = '${anna.id}'`), 0, tabelle);
    }
    // Direkt anna↔ben: ben war noch drin, die Unterhaltung bleibt für ihn; alle ohne Teilnehmer sind weg.
    assert.equal(await zahl("SELECT count(*)::int AS n FROM chat.unterhaltungen u WHERE NOT EXISTS (SELECT 1 FROM chat.teilnehmer t WHERE t.unterhaltung_id = u.id)"), 0);
    assert.equal((await schreiben(ben, ab, { inhalt: "allein" })).status, 409, "Gegenüber ist weg");
  });

  test("Smoke grün, Fremdschlüssel haben Indizes, Rolle chat liest keine fremden Schemas", async () => {
    await m().manifest.smoke!(m().kontext);
    const u = new URL(TEST_PG!); u.pathname = `/${DB}`;
    const c = new Client({ connectionString: u.toString() });
    await c.connect();
    try {
      assert.deepEqual(await fkOhneIndex(c, ["chat"]), []);
      await c.query("SET ROLE chat");
      await assert.rejects(c.query("SELECT 1 FROM profil.profile LIMIT 1"), { code: "42501" });
    } finally { await c.end(); }
  });
});
