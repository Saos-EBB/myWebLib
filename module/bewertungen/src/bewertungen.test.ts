import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import bewertungen from "./index";

const leer = { version: "0.1.0", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} } as const;
// Ersatz für katalog: bewertungen braucht es nur für die Startreihenfolge (Produkt-IDs sind katalog-IDs).
const katalog = defineModul({ ...leer, name: "katalog", zweck: "Test-Ersatz." });
// Ersatz für bestellung: Port `kauf_pruefen` mit dem Vertrag aus docs/kernel/verbindungen.md. Module importieren sich nie.
const kaeufe = new Map<string, string>(); // `${konto-id oder token}|${produktId}` → bestellungId
const bestellung = defineModul({
  ...leer, name: "bestellung", zweck: "Test-Anbieter.",
  ports: {
    kauf_pruefen: {
      ein: z.object({ produktId: z.uuid(), kaeufer: z.union([z.object({ konto: z.uuid() }).strict(), z.object({ token: z.string().min(1).max(200) }).strict()]) }).strict(),
      aus: z.object({ bestellungId: z.uuid().nullable() }).strict(),
      fn: (e: { produktId: string; kaeufer: { konto?: string; token?: string } }) => ({ bestellungId: kaeufe.get(`${e.kaeufer.konto ?? e.kaeufer.token}|${e.produktId}`) ?? null }),
    },
  },
});
// Ersatz für moderation: Port `text_pruefen` mit demselben Schema wie das echte Modul.
const moderation = defineModul({
  ...leer, name: "moderation", zweck: "Test-Anbieter.",
  ports: { text_pruefen: { ein: z.object({ text: z.string().max(5000) }).strict(), aus: z.object({ treffer: z.boolean() }).strict(), fn: (e: { text: string }) => ({ treffer: e.text.includes("BÖSE") }) } },
});

describe("bewertungen ohne DB", () => {
  test("Manifest gültig, Kernel lädt es mit und ohne moderation", async () => {
    assert.deepEqual(pruefeManifest(bewertungen), []);
    for (const mit of [[], [moderation]]) {
      const k = await ladeKernel({ manifeste: [bewertungen, katalog, bestellung, ...mit], tenant: { module: { bewertungen: {}, katalog: {}, bestellung: {}, ...(mit.length ? { moderation: {} } : {}) } }, log: () => {} });
      assert.ok(k.module.some((m) => m.manifest.name === "bewertungen"));
      await k.stoppen();
    }
  });
  test("ohne katalog oder bestellung startet der Kernel nicht, falsche Config auch nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [bewertungen, katalog], tenant: { module: { bewertungen: {}, katalog: {} } }, log: () => {} }));
    await assert.rejects(ladeKernel({ manifeste: [bewertungen, bestellung], tenant: { module: { bewertungen: {}, bestellung: {} } }, log: () => {} }));
    for (const config of [{ freigabeVorAnzeige: "ja" }, { bewertungenProStunde: 0 }, { extra: 1 }]) {
      await assert.rejects(ladeKernel({ manifeste: [bewertungen, katalog, bestellung], tenant: { module: { bewertungen: config, katalog: {}, bestellung: {} } }, log: () => {} }));
    }
  });
  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_bewertungen_test";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P1 = U(101); const P2 = U(102); const P3 = U(103); const P4 = U(104);

describe("bewertungen gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const events: unknown[] = [];
  const hoerer = defineModul({
    ...leer, name: "hoerer", zweck: "Hört auf Bewertungs-Events.",
    events: { hoert: { "bewertungen.eingegangen": async (d) => { events.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "bewertungen", "katalog", "bestellung", "moderation", "hoerer"], { fakes: ["katalog", "bestellung", "moderation"] });
    k = await ladeKernel({
      manifeste: [bewertungen, katalog, bestellung, moderation, hoerer], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, bewertungen: { bewertungenProStunde: 500 }, katalog: {}, bestellung: {}, moderation: {}, hoerer: {} } },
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
  const einstellung = (freigabeVorAnzeige: boolean) => senden("PUT", "/api/kernel/einstellungen/bewertungen", { werte: { freigabeVorAnzeige } }, boss.cookie);
  const liste = async (p: string, cookie?: string) => (await holen(`/api/bewertungen/${p}`, cookie)).json();
  let anna: Konto; let ben: Konto; let carl: Konto; let mod: Konto; let boss: Konto;
  let n = 0;
  /** Gast mit Token für ein Produkt, mit eigener Bestellung. */
  const gast = (produkt: string) => { const token = `tok-${++n}`; kaeufe.set(`${token}|${produkt}`, U(5000 + n)); return token; };

  test("Nur Käufer: Konto mit Kauf 201, ohne Kauf 403, Gast mit Token 201, falsches Token 403, ohne alles 401, Eingaben streng", async () => {
    anna = await konto("anna@example.at"); ben = await konto("ben@example.at"); carl = await konto("carl@example.at"); mod = await konto("mod@example.at"); boss = await konto("boss@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('freigeber', '{bewertungen.freigeben}'), ('chef', '{kernel.admin}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${mod.id}', 'freigeber'), ('${boss.id}', 'chef')`, DB);
    kaeufe.set(`${anna.id}|${P1}`, U(201)); kaeufe.set(`${ben.id}|${P1}`, U(202));
    const b = { produktId: P1, sterne: 5, text: "Sehr gut", anzeigename: "Anna" };
    assert.equal((await senden("POST", "/api/bewertungen", b)).status, 401, "ohne Sitzung und Token");
    assert.equal((await senden("POST", "/api/bewertungen", b, carl.cookie)).status, 403, "Konto ohne Kauf");
    assert.equal((await senden("POST", "/api/bewertungen", { ...b, bestellToken: "falsch" })).status, 403, "falsches Token");
    const gut = gast(P1);
    const g = await senden("POST", "/api/bewertungen", { ...b, anzeigename: "Gast", bestellToken: gut });
    assert.equal(g.status, 201);
    assert.equal((await g.json()).status, "offen", "Standard: erst nach Freigabe");
    const r = await senden("POST", "/api/bewertungen", b, anna.cookie);
    assert.equal(r.status, 201);
    for (const schlecht of [{ sterne: 0 }, { sterne: 6 }, { sterne: 2.5 }, { text: "x".repeat(1001) }, { anzeigename: "" }, { anzeigename: "x".repeat(41) }, { extra: 1 }, { produktId: "kaputt" }]) {
      assert.equal((await senden("POST", "/api/bewertungen", { ...b, ...schlecht }, anna.cookie)).status, 400, JSON.stringify(schlecht));
    }
    assert.equal(await zahl("SELECT count(*)::int AS n FROM bewertungen.bewertungen"), 2);
  });

  test("bewertungen.eingegangen: ein Event je Bewertung, ohne Text, Name und Käufer; Fehlschläge senden nichts", async () => {
    // Früh im Lauf, solange die Zustellung (pg-boss, ein Job je Poll) noch keinen Rückstau hat.
    const r = await (await senden("POST", "/api/bewertungen", { produktId: P4, sterne: 3, text: "Geheim", anzeigename: "Gina", bestellToken: gast(P4) })).json();
    const meine = () => events.filter((e) => (e as { id: string }).id === r.id);
    await warte(() => meine().length === 1);
    assert.deepEqual(meine()[0], { id: r.id, produktId: P4, sterne: 3, status: "offen" });
    await senden("POST", "/api/bewertungen", { produktId: P4, sterne: 9, bestellToken: "tok-1" });
    await senden("POST", "/api/bewertungen", { produktId: P4, sterne: 3, bestellToken: "falsch" });
    const gesamt = events.length;
    await k.queue!.verteilen();
    await new Promise((x) => setTimeout(x, 300));
    assert.equal(events.length, gesamt, "Fehlschläge senden kein Event");
    assert.equal(meine().length, 1, "genau einmal");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P4}'`), 1);
    await admin(`DELETE FROM bewertungen.bewertungen WHERE produkt_id = '${P4}'`, DB); // die Folgetests zählen offene Bewertungen
  });

  test("Unfreigegeben nicht öffentlich (auch nicht in Schnitt und Anzahl), meine zeigt sie, nach freigeben sichtbar ohne Käufer-IDs", async () => {
    const gast0 = await liste(P1);
    assert.deepEqual([gast0.schnitt, gast0.anzahl, gast0.bewertungen, gast0.weiter, gast0.meine], [null, 0, [], null, null]);
    const mein = await liste(P1, anna.cookie);
    assert.equal(mein.anzahl, 0);
    assert.deepEqual([mein.meine.status, mein.meine.sterne, mein.meine.text, mein.meine.anzeigename], ["offen", 5, "Sehr gut", "Anna"]);
    assert.equal((await liste(P1, ben.cookie)).meine, null, "fremde Bewertung ist nicht meine");
    const offen = await (await holen("/api/bewertungen/admin", mod.cookie)).json();
    assert.equal(offen.bewertungen.length, 2);
    for (const o of offen.bewertungen) assert.ok(!("user_id" in o) && !("userId" in o) && !("bestellungId" in o) && !("bestellung_id" in o));
    const id = offen.bewertungen.find((o: { anzeigename: string }) => o.anzeigename === "Anna").id;
    assert.equal((await senden("POST", `/api/bewertungen/${id}/freigeben`, undefined, mod.cookie)).status, 200);
    const nach = await liste(P1, ben.cookie);
    assert.equal(nach.anzahl, 1);
    assert.equal(nach.schnitt, 5);
    assert.deepEqual(Object.keys(nach.bewertungen[0]).sort(), ["anzeigename", "erstellt", "id", "mein", "sterne", "text"]);
    assert.equal(nach.bewertungen[0].mein, false);
    assert.equal((await liste(P1, anna.cookie)).bewertungen[0].mein, true);
    assert.equal((await liste(P1, anna.cookie)).meine.status, "frei");
    assert.equal((await holen(`/api/bewertungen/kaputt`)).status, 404);
    assert.equal((await holen(`/api/bewertungen/${P1}?extra=1`)).status, 400);
  });

  test("Freigeben: ohne Recht 403, anonym 401, unbekannt 404, doppelt idempotent mit einer Audit-Zeile je Wechsel", async () => {
    const offen = (await (await holen("/api/bewertungen/admin", mod.cookie)).json()).bewertungen;
    assert.equal(offen.length, 1);
    const id = offen[0].id;
    assert.equal((await senden("POST", `/api/bewertungen/${id}/freigeben`, undefined, anna.cookie)).status, 403);
    assert.equal((await senden("POST", `/api/bewertungen/${id}/freigeben`)).status, 401);
    assert.equal((await holen("/api/bewertungen/admin", anna.cookie)).status, 403);
    assert.equal((await senden("POST", `/api/bewertungen/${U(9)}/freigeben`, undefined, mod.cookie)).status, 404);
    assert.equal((await senden("POST", `/api/bewertungen/${id}/freigeben`, undefined, mod.cookie)).status, 200);
    assert.equal((await senden("POST", `/api/bewertungen/${id}/freigeben`, undefined, mod.cookie)).status, 200);
    const audit = (await admin("SELECT modul, akteur, aktion, ziel FROM kernel.audit WHERE modul = 'bewertungen' AND aktion = 'bewertung_freigegeben' ORDER BY id", DB)).rows;
    assert.equal(audit.length, 2, "Anna (Test davor) und Gast");
    assert.deepEqual(audit.map((a) => a.akteur), [mod.id, mod.id]);
    assert.equal(audit[1].ziel, id);
    const frei = await (await holen("/api/bewertungen/admin?status=frei", mod.cookie)).json();
    assert.equal(frei.bewertungen.length, 2);
    assert.equal((await holen("/api/bewertungen/admin?status=x", mod.cookie)).status, 400);
  });

  test("Erneut bewerten: Konto überschreibt (eine Zeile), Status zurück auf offen; zwei Bestellungen als Gast = zwei Zeilen", async () => {
    const r = await senden("POST", "/api/bewertungen", { produktId: P1, sterne: 2, text: "Doch nicht so toll" }, anna.cookie);
    assert.equal(r.status, 201);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id = '${anna.id}' AND produkt_id = '${P1}'`), 1);
    const z = (await admin(`SELECT sterne, text, status, freigegeben_am FROM bewertungen.bewertungen WHERE user_id = '${anna.id}'`, DB)).rows[0];
    assert.deepEqual([z.sterne, z.text, z.status, z.freigegeben_am], [2, "Doch nicht so toll", "offen", null]);
    assert.equal((await liste(P1)).anzahl, 1, "die alte Bewertung zählt nicht mehr");
    // Freigeben für den Rest der Tests
    const id = (await (await holen("/api/bewertungen/admin", mod.cookie)).json()).bewertungen[0].id;
    await senden("POST", `/api/bewertungen/${id}/freigeben`, undefined, mod.cookie);

    const t1 = `tok-zwei-a`; const t2 = `tok-zwei-b`;
    kaeufe.set(`${t1}|${P2}`, U(7001)); kaeufe.set(`${t2}|${P2}`, U(7002));
    assert.equal((await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 4, bestellToken: t1 })).status, 201);
    assert.equal((await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 3, bestellToken: t1 })).status, 201);
    assert.equal((await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 3, bestellToken: t2 })).status, 201);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P2}'`), 2, "je Bestellung eine");
    assert.equal(await zahl(`SELECT sterne::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P2}' AND bestellung_id = '${U(7001)}'`), 3);
  });

  test("Ablehnen: ohne Grund 400, ohne Recht 403, mit Grund 204 und Audit, danach weg und 404", async () => {
    const id = (await (await holen("/api/bewertungen/admin", mod.cookie)).json()).bewertungen.find((b: { produktId: string }) => b.produktId === P2).id;
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}`, undefined, mod.cookie)).status, 400);
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}?grund=`, undefined, mod.cookie)).status, 400);
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}?grund=Werbung`, undefined, anna.cookie)).status, 403);
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}?grund=Werbung`)).status, 401);
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}?grund=Werbung`, undefined, mod.cookie)).status, 204);
    assert.equal((await senden("DELETE", `/api/bewertungen/${id}?grund=Werbung`, undefined, mod.cookie)).status, 404);
    const a = (await admin("SELECT akteur, ziel, grund, details FROM kernel.audit WHERE modul = 'bewertungen' AND aktion = 'bewertung_entfernt'", DB)).rows;
    assert.equal(a.length, 1);
    assert.deepEqual([a[0].akteur, a[0].ziel, a[0].grund, a[0].details.produktId], [mod.id, id, "Werbung", P2]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE id = '${id}'`), 0);
  });

  test("Eigene löschen: Konto 204, ohne Bewertung 404, Gast mit Token 204, falsches Token 404, ohne alles 401, fremde unerreichbar", async () => {
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1 })).status, 401);
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1 }, carl.cookie)).status, 404, "carl hat nichts");
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1, extra: 1 }, anna.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1, bestellToken: "falsch" })).status, 404);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P1}'`), 2, "nichts verloren");
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1 }, anna.cookie)).status, 204);
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1 }, anna.cookie)).status, 404);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id = '${anna.id}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P1}'`), 1, "die Gastbewertung blieb");
    assert.equal((await senden("POST", "/api/bewertungen/eigene/loeschen", { produktId: P1, bestellToken: "tok-1" })).status, 204);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE produkt_id = '${P1}'`), 0);
  });

  test("Freigabe aus: sofort sichtbar; Keyset mit 25 Bewertungen ohne Lücke und Dublette, kaputter Cursor 400, Schnitt gerundet", async () => {
    assert.equal((await einstellung(false)).status, 204);
    const r = await senden("POST", "/api/bewertungen", { produktId: P1, sterne: 1, bestellToken: gast(P1) });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).status, "frei");
    assert.equal((await liste(P1)).anzahl, 1);
    await admin(`DELETE FROM bewertungen.bewertungen`, DB);

    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await (await senden("POST", "/api/bewertungen", { produktId: P2, sterne: (i % 5) + 1, text: `Nr ${i}`, bestellToken: gast(P2) })).json()).id);
    const s1 = await (await holen(`/api/bewertungen/${P2}?limit=10`)).json();
    assert.equal(s1.bewertungen.length, 10);
    assert.ok(s1.weiter);
    assert.equal(s1.anzahl, 25);
    assert.equal(s1.schnitt, 3);
    const s2 = await (await holen(`/api/bewertungen/${P2}?limit=10&vor=${encodeURIComponent(s1.weiter)}`)).json();
    const s3 = await (await holen(`/api/bewertungen/${P2}?limit=10&vor=${encodeURIComponent(s2.weiter)}`)).json();
    assert.equal(s3.bewertungen.length, 5);
    assert.equal(s3.weiter, null);
    const alle = [...s1.bewertungen, ...s2.bewertungen, ...s3.bewertungen].map((b: { id: string }) => b.id);
    assert.equal(new Set(alle).size, 25);
    assert.deepEqual(alle, [...ids].reverse(), "neueste zuerst");
    assert.equal((await holen(`/api/bewertungen/${P2}?vor=kaputt`)).status, 400);
    assert.equal((await holen(`/api/bewertungen/${P2}?vor=${Buffer.from("x|y").toString("base64url")}`)).status, 400);
    assert.equal((await holen(`/api/bewertungen/${P2}?limit=51`)).status, 400);

    for (const s of [5, 4, 4]) await senden("POST", "/api/bewertungen", { produktId: P3, sterne: s, bestellToken: gast(P3) });
    assert.equal((await liste(P3)).schnitt, 4.3);
    await senden("POST", "/api/bewertungen", { produktId: P3, sterne: 5, bestellToken: gast(P3) });
    assert.equal((await liste(P3)).schnitt, 4.5);
  });

  test("Wortfilter: Treffer hält die Bewertung zurück (offen) auch bei Freigabe aus; ohne Treffer sofort frei", async () => {
    const gut = await (await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 5, text: "Prima", bestellToken: gast(P2) })).json();
    const boese = await (await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 5, text: "BÖSE Werbung", bestellToken: gast(P2) })).json();
    assert.equal(gut.status, "frei");
    assert.equal(boese.status, "offen");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE id = '${boese.id}' AND status = 'offen'`), 1);
    const ohneText = await (await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 5, bestellToken: gast(P2) })).json();
    assert.equal(ohneText.status, "frei", "ohne Text kein Filteraufruf");
    const name = await (await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 5, anzeigename: "BÖSE Name", bestellToken: gast(P2) })).json();
    assert.equal(name.status, "offen", "Treffer im Anzeigenamen hält zurück");
  });

  test("DSGVO: export liefert eigene Bewertungen (alle Status), loeschen und konto.geloescht entfernen sie, doppelt idempotent, Gast unberührt", async () => {
    assert.equal((await einstellung(true)).status, 204);
    kaeufe.set(`${ben.id}|${P3}`, U(8001)); kaeufe.set(`${carl.id}|${P3}`, U(8002)); kaeufe.set(`${carl.id}|${P2}`, U(8003));
    await senden("POST", "/api/bewertungen", { produktId: P3, sterne: 4, text: "Von Ben", bestellToken: undefined }, ben.cookie);
    await senden("POST", "/api/bewertungen", { produktId: P2, sterne: 2 }, carl.cookie);
    await senden("POST", "/api/bewertungen", { produktId: P3, sterne: 1, text: "Von Carl" }, carl.cookie);
    const m = modul("bewertungen");
    const e = await m.manifest.export!(carl.id, m.kontext) as { bewertungen: { text: string | null; status: string }[] };
    assert.equal(e.bewertungen.length, 2);
    assert.deepEqual(e.bewertungen.map((b) => b.status), ["offen", "offen"]);
    await m.manifest.loeschen!(carl.id, m.kontext);
    await m.manifest.loeschen!(carl.id, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id = '${carl.id}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id = '${ben.id}'`), 1);
    assert.ok(await zahl("SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id IS NULL") > 0, "Gastbewertungen bleiben");
    const gastVorher = await zahl("SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id IS NULL");
    const kt = modul("konto");
    await kt.manifest.loeschen!(ben.id, kt.kontext);
    await warte(async () => await zahl(`SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id = '${ben.id}'`) === 0);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM bewertungen.bewertungen WHERE user_id IS NULL"), gastVorher);
  });

  test("Smoke grün, FK-Index vollständig, Tabelle nur im Schema bewertungen", async () => {
    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try {
      assert.deepEqual(await fkOhneIndex(c, ["bewertungen"]), []);
      const { rows } = await c.query("SELECT table_schema FROM information_schema.tables WHERE table_name = 'bewertungen' AND table_schema NOT IN ('information_schema','pg_catalog')");
      assert.deepEqual(rows.map((r) => r.table_schema), ["bewertungen"]);
    } finally { await c.end(); }
  });
});

describe("bewertungen ohne moderation", { skip }, () => {
  test("Freigabe aus: auch ein Text mit „BÖSE“ ist sofort frei (kein Filter ohne moderation)", async () => {
    const t = await testDb("modul_bewertungen_ohne_test", ["konto", "bewertungen", "katalog", "bestellung"], { fakes: ["katalog", "bestellung"] });
    const k = await ladeKernel({
      manifeste: [bewertungen, katalog, bestellung], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, bewertungen: { freigabeVorAnzeige: false }, katalog: {}, bestellung: {} } },
    });
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    const url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    try {
      kaeufe.set(`tok-ohne|${P1}`, U(9001));
      const r = await fetch(`${url}/api/bewertungen`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ produktId: P1, sterne: 5, text: "BÖSE", bestellToken: "tok-ohne" }) });
      assert.equal(r.status, 201);
      assert.equal((await r.json()).status, "frei");
    } finally {
      await host.stoppen(); await k.stoppen(); await t.abraeumen();
    }
  });
});
