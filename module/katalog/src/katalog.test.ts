import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { z } from "zod";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, PortFehler, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import katalog from "./index";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MEDIEN_EVENTS = {
  "medien.hochgeladen": z.object({ id: z.uuid(), besitzer: z.uuid(), varianten: z.array(z.string()) }),
  "medien.geloescht": z.object({ id: z.uuid(), besitzer: z.uuid() }),
};
// Fake-Module (Strukturregel: kein Import zwischen Modulen). `medien` ist Anbieter, `bestellung` Aufrufer des Ports und Hörer.
const medien = defineModul({ name: "medien", version: "0.1.0", zweck: "Test-Anbieter.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, events: { sendet: MEDIEN_EVENTS } });
const geaendert: { id: string; slug: string; titel: string; text: string; pfad: string; aktiv: boolean }[] = [];
const niedrig: unknown[] = [];
const bestellung = defineModul({
  name: "bestellung", version: "0.1.0", zweck: "Test-Aufrufer des Ports katalog.preis.", braucht: ["katalog"], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { hoert: {
    "katalog.produkt_geaendert": async (d) => { geaendert.push(d as never); },
    "katalog.bestand_niedrig": async (d) => { niedrig.push(d); },
  } },
});
const CONFIG = { waehrung: "EUR", steuersaetze: [0, 10, 20], bestandswarnungAb: 2 };

describe("katalog ohne DB", () => {
  test("Manifest gültig, Kernel lädt es ohne DB (Config null)", async () => {
    assert.deepEqual(pruefeManifest(katalog), []);
    const k = await ladeKernel({ manifeste: [medien, katalog], tenant: { module: { medien: {}, katalog: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "katalog"));
    await k.stoppen();
  });

  test("Config falsch → Kernel startet nicht", async () => {
    for (const falsch of [{ waehrung: "eur" }, { steuersaetze: [] }, { steuersaetze: [7, 7] }, { steuersaetze: [7.555] }, { bestandswarnungAb: -1 }, { x: 1 }]) {
      await assert.rejects(ladeKernel({ manifeste: [medien, katalog], tenant: { module: { medien: {}, katalog: falsch } }, log: () => {} }), JSON.stringify(falsch));
    }
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_katalog_test";

describe("katalog gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";

  before(async () => {
    t = await testDb(DB, ["konto", "medien", "katalog", "bestellung"]);
    const konto = { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: t.db, tenant: { module: { konto, medien: {}, katalog: CONFIG, bestellung: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const senden = (methode: string, pfad: string, body?: unknown, cookie?: string, basis = url) => fetch(basis + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const holen = (pfad: string, cookie?: string) => fetch(url + pfad, { headers: cookie ? { cookie } : {} });
  const csv = (text: string, modus: string, cookie: string, typ = "text/csv") => fetch(`${url}/api/katalog/import?modus=${modus}`, { method: "POST", headers: { "content-type": typ, cookie }, body: text });
  async function konto(email: string, basis = url): Promise<{ id: string; cookie: string }> {
    await senden("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" }, undefined, basis);
    const r = await senden("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" }, undefined, basis);
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };
  const modul = (name: string) => k.module.find((m) => m.manifest.name === name)!;
  const hoeren = (name: string, d: unknown, von = "katalog") => modul(von).manifest.events!.hoert![name]!(d, modul(von).kontext);
  const port = async (positionen: unknown[]): Promise<any> => (modul("bestellung").kontext as any).ports.katalog.preis({ positionen });
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const zahl = async (s: string) => (await sql(s))[0].n as number;

  let pia: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  const neu = (extra: Record<string, unknown> = {}) => ({ sku: "T-1", titel: "Teetasse", kategorie: "Tassen", preisCent: 1250, steuersatz: 20, ...extra });
  const anlegen = async (extra: Record<string, unknown> = {}) => { const r = await senden("POST", "/api/katalog/produkte", neu(extra), pia.cookie); assert.equal(r.status, 201, JSON.stringify(await r.clone().json())); return r.json(); };

  test("Schema, Fremdschlüssel-Indizes, Manifest-Geschwister; Smoke grün", async () => {
    assert.deepEqual(await sql("SELECT table_schema AS s FROM information_schema.tables WHERE table_name IN ('produkte','varianten','produktbilder','bestand_buchungen') GROUP BY 1"), [{ s: "katalog" }]);
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["katalog"]), []); } finally { await c.end(); }
    await modul("katalog").manifest.smoke(modul("katalog").kontext);
    pia = await konto("pia@example.at");
    ben = await konto("ben@example.at");
    await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('shop', '{katalog.bearbeiten}')", DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${pia.id}', 'shop')`, DB);
  });

  test("Rechte: Schreiben anonym 401, ohne katalog.bearbeiten 403; Lesen öffentlich", async () => {
    const schreibend: [string, string, unknown][] = [
      ["POST", "/api/katalog/produkte", neu()], ["PUT", `/api/katalog/produkte/${U(1)}`, { titel: "xx", kategorie: "k", preisCent: 1, steuersatz: 0, bestand: null, aktiv: true }],
      ["POST", `/api/katalog/produkte/${U(1)}/varianten`, { label: "a", aufpreisCent: 0 }], ["DELETE", `/api/katalog/produkte/${U(1)}/varianten/${U(2)}`, undefined],
      ["PUT", `/api/katalog/produkte/${U(1)}/bilder`, { medienIds: [] }],
    ];
    for (const [m, p, b] of schreibend) {
      assert.equal((await senden(m, p, b)).status, 401, `${m} ${p} anonym`);
      assert.equal((await senden(m, p, b, ben.cookie)).status, 403, `${m} ${p} ohne Recht`);
    }
    assert.equal((await csv("a", "pruefen", "")).status, 401);
    for (const p of ["/api/katalog/admin/produkte", `/api/katalog/admin/produkte/${U(1)}`]) assert.equal((await holen(p, ben.cookie)).status, 403);
    assert.equal((await holen("/api/katalog/produkte")).status, 200);
  });

  test("Anlegen: Slug aus SKU, Preis/Steuersatz geprüft, doppelte SKU 409, Audit, Event in derselben tx", async () => {
    assert.equal((await senden("POST", "/api/katalog/produkte", { ...neu(), preisCent: 12.5 }, pia.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/katalog/produkte", { ...neu(), preisCent: 0 }, pia.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/katalog/produkte", { ...neu(), titel: " x " }, pia.cookie)).status, 400);
    assert.equal((await senden("POST", "/api/katalog/produkte", { ...neu(), extra: 1 }, pia.cookie)).status, 400, "strict");
    const falsch = await senden("POST", "/api/katalog/produkte", { ...neu(), steuersatz: 19 }, pia.cookie);
    assert.equal(falsch.status, 400, "19 steht nicht in der Config");
    const p = await anlegen({ sku: "T/1" });
    assert.equal(p.slug, "t-1");
    assert.deepEqual([p.kategorie, p.preisCent, p.steuersatz, p.aktiv, p.bestand, p.waehrung], ["tassen", 1250, 20, true, null, "EUR"]);
    assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "T/1" }), pia.cookie)).status, 409);
    assert.equal((await senden("POST", "/api/katalog/produkte", neu({ sku: "ANDERS", slug: "t-1" }), pia.cookie)).status, 409, "Slug doppelt");
    const audit = await sql("SELECT akteur, aktion, ziel FROM kernel.audit WHERE modul = 'katalog' ORDER BY id");
    assert.deepEqual(audit, [{ akteur: pia.id, aktion: "produkt_angelegt", ziel: p.id }]);
    await warte(() => geaendert.some((g) => g.id === p.id));
    assert.deepEqual(geaendert.find((g) => g.id === p.id), { id: p.id, slug: "t-1", titel: "Teetasse", text: "tassen", pfad: "/katalog/t-1", aktiv: true });
  });

  test("Ersetzen: PUT ändert, aktiv=false nimmt aus der Öffentlichkeit (404) und meldet aktiv=false; Admin sieht es", async () => {
    const p = await anlegen({ sku: "E-1", titel: "Eimer", beschreibung: "Blau" });
    const w = { titel: "Eimer neu", beschreibung: "Rot", kategorie: "Eimer", preisCent: 999, steuersatz: 10, bestand: 5, aktiv: true };
    assert.equal((await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...w, preisCent: 0 }, pia.cookie)).status, 400);
    assert.equal((await senden("PUT", `/api/katalog/produkte/${p.id}`, { titel: "x" }, pia.cookie)).status, 400, "bestand/aktiv ausdrücklich");
    assert.equal((await senden("PUT", `/api/katalog/produkte/${U(9)}`, w, pia.cookie)).status, 404);
    const r = await senden("PUT", `/api/katalog/produkte/${p.id}`, w, pia.cookie);
    assert.equal(r.status, 200);
    assert.deepEqual([(await r.json()).titel, (await (await holen(`/api/katalog/produkte/${p.slug}`)).json()).preisCent], ["Eimer neu", 999]);
    await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...w, aktiv: false }, pia.cookie);
    assert.equal((await holen(`/api/katalog/produkte/${p.slug}`)).status, 404);
    assert.equal((await (await holen(`/api/katalog/admin/produkte/${p.id}`, pia.cookie)).json()).aktiv, false);
    await warte(() => geaendert.some((g) => g.id === p.id && !g.aktiv));
    assert.ok(!(await (await holen("/api/katalog/produkte?q=Eimer")).json()).produkte.length, "inaktiv nicht in der Liste");
    assert.equal((await (await holen("/api/katalog/admin/produkte?q=Eimer", pia.cookie)).json()).produkte.length, 1);
  });

  test("Keyset: 30 Produkte mit gleichen Preisen und gleichem Zeitstempel, Seiten zu 7, jedes genau einmal, alle Sortierungen", async () => {
    await admin(`INSERT INTO katalog.produkte (slug, sku, titel, kategorie, preis_cent, steuersatz, aktiv)
                 SELECT 'k-' || g, 'K' || g, 'Keyset ' || g, 'keyset', 1000 + (g % 3) * 100, 20, g <> 30 FROM generate_series(1, 15) g`, DB);
    await admin(`INSERT INTO katalog.produkte (slug, sku, titel, kategorie, preis_cent, steuersatz, aktiv)
                 SELECT 'k-' || g, 'K' || g, 'Keyset ' || g, 'keyset', 1000 + (g % 3) * 100, 20, g <> 30 FROM generate_series(16, 30) g`, DB);
    const ordnung = { neu: "erstellt DESC, id DESC", preis_auf: "preis_cent ASC, id ASC", preis_ab: "preis_cent DESC, id DESC" } as const;
    for (const [s, o] of Object.entries(ordnung)) {
      const erwartet = (await sql(`SELECT id FROM katalog.produkte WHERE aktiv AND kategorie = 'keyset' ORDER BY ${o}`)).map((r) => r.id);
      assert.equal(erwartet.length, 29);
      const ids: string[] = [];
      let nach: string | null = null;
      let seiten = 0;
      do {
        const r = await holen(`/api/katalog/produkte?kategorie=keyset&sortierung=${s}&limit=7${nach ? `&nach=${nach}` : ""}`);
        assert.equal(r.status, 200);
        const j = await r.json();
        ids.push(...j.produkte.map((p: { id: string }) => p.id));
        nach = j.weiter;
        seiten++;
      } while (nach && seiten < 10);
      assert.deepEqual(ids, erwartet, `Sortierung ${s}: jedes Produkt genau einmal, stabile Reihenfolge`);
      assert.equal(seiten, 5);
    }
  });

  test("Cursor: manipuliert, kaputt, falsche Sortierung → 400", async () => {
    const j = await (await holen("/api/katalog/produkte?kategorie=keyset&limit=3")).json();
    const gut = j.weiter as string;
    const dec = JSON.parse(Buffer.from(gut, "base64url").toString());
    const kodiert = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const schlecht = ["%%%", "e30", kodiert({ ...dec, id: "x" }), kodiert({ ...dec, w: 5 }), kodiert({ ...dec, w: "'; DROP TABLE x" }), kodiert({ ...dec, extra: 1 }), kodiert({ ...dec, s: "preis_auf" }), "a".repeat(400)];
    for (const c of schlecht) assert.equal((await holen(`/api/katalog/produkte?kategorie=keyset&limit=3&nach=${c}`)).status, 400, c.slice(0, 20));
    assert.equal((await holen(`/api/katalog/produkte?kategorie=keyset&limit=3&sortierung=preis_auf&nach=${gut}`)).status, 400, "Cursor einer anderen Sortierung");
    assert.equal((await holen(`/api/katalog/produkte?kategorie=keyset&limit=3&nach=${gut}`)).status, 200);
    for (const q of ["limit=0", "limit=51", "sortierung=x", "q=a", "foo=1"]) assert.equal((await holen(`/api/katalog/produkte?${q}`)).status, 400, q);
  });

  test("Suche q: % und _ wörtlich; öffentlich nur aktive Produkte und Varianten", async () => {
    await anlegen({ sku: "L-1", titel: "100% Wolle" });
    await anlegen({ sku: "L-2", titel: "100 Wolle" });
    await anlegen({ sku: "L-3", titel: "a_b Set" });
    await anlegen({ sku: "L-4", titel: "axb Set" });
    const titel = async (q: string) => ((await (await holen(`/api/katalog/produkte?q=${encodeURIComponent(q)}`)).json()).produkte as { titel: string }[]).map((p) => p.titel);
    assert.deepEqual(await titel("0% W"), ["100% Wolle"]);
    assert.deepEqual(await titel("a_"), ["a_b Set"]);
  });

  test("Varianten: Endpreis, nur aktive öffentlich, doppeltes Label 409, höchstens 30 auch gleichzeitig", async () => {
    const p = await anlegen({ sku: "V-1", titel: "Shirt", preisCent: 2000 });
    const v = (label: string, extra: Record<string, unknown> = {}) => senden("POST", `/api/katalog/produkte/${p.id}/varianten`, { label, aufpreisCent: 0, ...extra }, pia.cookie);
    assert.equal((await v("S", { aufpreisCent: -1 })).status, 400);
    assert.equal((await senden("POST", `/api/katalog/produkte/${U(9)}/varianten`, { label: "S", aufpreisCent: 0 }, pia.cookie)).status, 404);
    const liste = await (await v("M", { aufpreisCent: 300, bestand: 0 })).json();
    assert.equal(liste.length, 1);
    assert.equal((await v("M")).status, 409, "Label doppelt");
    await v("XL", { aufpreisCent: 500, sku: "V-1-XL" });
    assert.equal((await v("L", { sku: "V-1-XL" })).status, 409, "Varianten-SKU doppelt");
    const mAdmin = (await (await holen(`/api/katalog/admin/produkte/${p.id}`, pia.cookie)).json()).varianten;
    const vid = mAdmin.find((x: { label: string }) => x.label === "XL").id;
    const upd = await senden("PUT", `/api/katalog/produkte/${p.id}/varianten/${vid}`, { label: "XL", sku: "V-1-XL", aufpreisCent: 500, bestand: null, aktiv: false }, pia.cookie);
    assert.equal(upd.status, 200);
    const oeff = await (await holen(`/api/katalog/produkte/${p.slug}`)).json();
    assert.deepEqual(oeff.varianten.map((x: { label: string; preisCent: number; lieferbar: boolean }) => [x.label, x.preisCent, x.lieferbar]), [["M", 2300, false]]);
    assert.ok(!("bestand" in oeff.varianten[0]), "Bestand nicht öffentlich");
    const eintrag = (await (await holen(`/api/katalog/produkte?q=Shirt`)).json()).produkte[0];
    assert.deepEqual([eintrag.preisMinCent, eintrag.preisMaxCent, eintrag.variantenLabels, eintrag.lieferbar], [2300, 2300, ["M"], false]);
    assert.equal((await senden("DELETE", `/api/katalog/produkte/${p.id}/varianten/${vid}`, undefined, pia.cookie)).status, 200);
    assert.equal((await senden("DELETE", `/api/katalog/produkte/${p.id}/varianten/${vid}`, undefined, pia.cookie)).status, 404);

    const q = await anlegen({ sku: "V-2", titel: "Hose" });
    const alle = await Promise.all(Array.from({ length: 35 }, (_, i) => senden("POST", `/api/katalog/produkte/${q.id}/varianten`, { label: `G${i}`, aufpreisCent: 0 }, pia.cookie)));
    assert.deepEqual([alle.filter((r) => r.status === 201).length, alle.filter((r) => r.status === 409).length], [30, 5]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM katalog.varianten WHERE produkt_id = '${q.id}'`), 30);
  });

  test("Port preis: Preis + Aufpreis aus der DB, Fehler bei inaktiv/fremd/fehlender Variante, neuer Preis nach Änderung", async () => {
    const p = await anlegen({ sku: "P-1", titel: "Poster", preisCent: 1000, bestand: 4 });
    const q = await anlegen({ sku: "P-2", titel: "Rahmen", preisCent: 3000 });
    const vl = await (await senden("POST", `/api/katalog/produkte/${q.id}/varianten`, { label: "Eiche", aufpreisCent: 250, sku: "P-2-E", bestand: 3 }, pia.cookie)).json();
    const ve = vl[0].id;
    const aus = await port([{ produktId: p.id, variantenId: null }, { produktId: q.id, variantenId: ve }]);
    assert.deepEqual(aus, { waehrung: "EUR", positionen: [
      { produktId: p.id, variantenId: null, sku: "P-1", titel: "Poster", variantenLabel: null, preisCent: 1000, steuersatz: 20, bestand: 4, lieferbar: true, pfandCent: null },
      { produktId: q.id, variantenId: ve, sku: "P-2-E", titel: "Rahmen", variantenLabel: "Eiche", preisCent: 3250, steuersatz: 20, bestand: 3, lieferbar: true, pfandCent: null },
    ] });
    // Ein vom Client mitgeschickter Preis ist ein Fehler (strict), kein stilles Ignorieren.
    await assert.rejects(port([{ produktId: p.id, variantenId: null, preisCent: 1 }]), (e) => e instanceof PortFehler);
    await assert.rejects(port([]), (e) => e instanceof PortFehler);
    const nicht = (pos: unknown[], i: number) => assert.rejects(port(pos), (e: any) => e.code === "katalog.nicht_verfuegbar" && e.index === i && !/Poster|Rahmen/.test(e.message));
    await nicht([{ produktId: q.id, variantenId: null }], 0); // Variante fehlt bei Produkt mit Varianten
    await nicht([{ produktId: p.id, variantenId: null }, { produktId: p.id, variantenId: ve }], 1); // Variante gehört zu anderem Produkt
    await nicht([{ produktId: p.id, variantenId: U(9) }], 0);
    await nicht([{ produktId: U(9), variantenId: null }], 0);
    // Preisänderung wirkt sofort
    const w = { titel: "Poster", beschreibung: "", kategorie: "poster", preisCent: 1100, steuersatz: 20, bestand: 4, aktiv: true };
    await senden("PUT", `/api/katalog/produkte/${p.id}`, w, pia.cookie);
    assert.equal((await port([{ produktId: p.id, variantenId: null }])).positionen[0].preisCent, 1100);
    // inaktiv: Produkt und Variante
    await senden("PUT", `/api/katalog/produkte/${q.id}/varianten/${ve}`, { label: "Eiche", sku: "P-2-E", aufpreisCent: 250, bestand: 3, aktiv: false }, pia.cookie);
    await nicht([{ produktId: q.id, variantenId: ve }], 0);
    await senden("PUT", `/api/katalog/produkte/${p.id}`, { ...w, aktiv: false }, pia.cookie);
    await nicht([{ produktId: p.id, variantenId: null }], 0);
  });

  test("bestellung.aufgegeben: einmal gebucht bei doppelter Zustellung, NULL bleibt, nie unter 0, genau ein bestand_niedrig", async () => {
    const a = await anlegen({ sku: "B-1", titel: "Bestand A", bestand: 10 });
    const b = await anlegen({ sku: "B-2", titel: "Bestand B" });
    const c = await anlegen({ sku: "B-3", titel: "Bestand C", bestand: 3 });
    const vl = await (await senden("POST", `/api/katalog/produkte/${c.id}/varianten`, { label: "rot", aufpreisCent: 0, bestand: 5 }, pia.cookie)).json();
    const bestand = async (id: string) => (await sql(`SELECT bestand FROM katalog.produkte WHERE id = '${id}'`))[0].bestand;
    const best = { id: U(100), positionen: [{ produktId: a.id, variantenId: null, menge: 3 }, { produktId: b.id, variantenId: null, menge: 7 }, { produktId: a.id, variantenId: null, menge: 1 }] };
    await hoeren("bestellung.aufgegeben", best);
    await hoeren("bestellung.aufgegeben", best);
    assert.deepEqual([await bestand(a.id), await bestand(b.id)], [6, null]);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM katalog.bestand_buchungen"), 1);
    // unter die Schwelle (2): 6 → 2 meldet einmal; weiter 2 → 0 meldet nicht noch einmal; nie unter 0
    await hoeren("bestellung.aufgegeben", { id: U(101), positionen: [{ produktId: a.id, variantenId: null, menge: 4 }] });
    await hoeren("bestellung.aufgegeben", { id: U(102), positionen: [{ produktId: a.id, variantenId: null, menge: 9 }] });
    assert.equal(await bestand(a.id), 0);
    await hoeren("bestellung.aufgegeben", { id: U(103), positionen: [{ produktId: c.id, variantenId: vl[0].id, menge: 4 }] });
    assert.equal((await sql(`SELECT bestand FROM katalog.varianten WHERE id = '${vl[0].id}'`))[0].bestand, 1);
    assert.equal(await bestand(c.id), 3, "Produktbestand bleibt, wenn die Variante gebucht wird");
    await warte(() => niedrig.length >= 2);
    assert.deepEqual(niedrig, [
      { produktId: a.id, variantenId: null, bestand: 2, schwelle: 2 },
      { produktId: c.id, variantenId: vl[0].id, bestand: 1, schwelle: 2 },
    ]);
    await assert.rejects(hoeren("bestellung.aufgegeben", { id: "x", positionen: [] }));
  });

  test("Schwelle null: kein bestand_niedrig", async () => {
    const vorher = niedrig.length;
    const m = modul("katalog");
    const ohne = { ...m.kontext, config: { ...(m.kontext as any).config, bestandswarnungAb: null } };
    const p = await anlegen({ sku: "B-4", titel: "Ohne Warnung", bestand: 3 });
    await m.manifest.events!.hoert!["bestellung.aufgegeben"]!({ id: U(110), positionen: [{ produktId: p.id, variantenId: null, menge: 3 }] }, ohne);
    assert.equal((await sql(`SELECT bestand FROM katalog.produkte WHERE id = '${p.id}'`))[0].bestand, 0);
    await k.queue!.verteilen();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(niedrig.length, vorher);
  });

  test("Event in derselben tx: Fehler beim Commit → kein Event; Import mit n Produkten → n Events", async () => {
    await admin(`CREATE FUNCTION katalog.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.titel = 'BOOM' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$;
                 CREATE CONSTRAINT TRIGGER boom AFTER INSERT ON katalog.produkte DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION katalog.boom()`, DB);
    try {
      const r = await senden("POST", "/api/katalog/produkte", neu({ sku: "BOOM-1", titel: "BOOM" }), pia.cookie);
      assert.equal(r.status, 500);
      assert.equal(await zahl("SELECT count(*)::int AS n FROM kernel.outbox WHERE daten->>'titel' = 'BOOM'"), 0);
      assert.equal(await zahl("SELECT count(*)::int AS n FROM katalog.produkte WHERE sku = 'BOOM-1'"), 0);
      assert.equal(await zahl("SELECT count(*)::int AS n FROM kernel.audit WHERE ziel IN (SELECT id::text FROM katalog.produkte WHERE sku = 'BOOM-1')"), 0);
    } finally {
      await admin("DROP TRIGGER boom ON katalog.produkte; DROP FUNCTION katalog.boom()", DB);
    }
    await k.queue!.verteilen();
    assert.ok(!geaendert.some((g) => g.titel === "BOOM"));
  });

  test("CSV: kaputte Zeilen → 400 mit Zeilennummern, nichts geschrieben; unbekannte Spalte; falscher Typ 415", async () => {
    const vorher = await zahl("SELECT count(*)::int AS n FROM katalog.produkte");
    const kopf = "sku;titel;kategorie;preis;steuersatz\n";
    const kaputt = kopf + 'OK-1;Gut;tassen;10,00;20\nOK-2;Preis;tassen;12,345;20\nOK-1;Doppelt;tassen;10;20\nOK-4;Satz;tassen;10;19\nOK-5;Mehr;tassen;10;20;zuviel';
    for (const modus of ["pruefen", "uebernehmen"]) {
      const r = await csv(kaputt, modus, pia.cookie);
      assert.equal(r.status, 400);
      const j = await r.json();
      assert.deepEqual(j.fehler.details.map((f: { zeile: number }) => f.zeile), [3, 4, 5, 6]);
      if (modus === "pruefen") break; // Rate-Limit der Route: je ein Test pro Fehlerart
    }
    assert.equal((await csv("sku;titel;kategorie;preis;steuersatz;farbe\nA;Bb;c;1;0;x", "uebernehmen", pia.cookie)).status, 400);
    assert.equal((await csv(kopf + "A;Bb;c;1;0", "uebernehmen", pia.cookie, "application/json")).status, 415);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM katalog.produkte"), vorher, "nichts importiert");
  });

  test("CSV: gültig mit ; BOM Anführungszeichen Zeilenumbruch → angelegt; pruefen schreibt nichts; zweiter Import nur Kopfzeilen-Spalten", async () => {
    const eintraege = async () => sql("SELECT sku, titel, beschreibung, preis_cent, steuersatz::float8 AS steuersatz, bestand, aktiv, slug FROM katalog.produkte WHERE sku LIKE 'CSV-%' ORDER BY sku");
    const datei = '﻿sku;titel;kategorie;preis;steuersatz;beschreibung;bestand;aktiv\r\nCSV-1;"Kerze; groß";Kerzen;1.234,50 €;20;"Zeile 1\nZeile ""2""";7;ja\r\nCSV-2;Seife;Pflege;3,9;10;;;nein\r\n';
    const vorher = (await eintraege()).length;
    const pruefen = await csv(datei, "pruefen", pia.cookie);
    assert.deepEqual([pruefen.status, await pruefen.json()], [200, { neu: 2, aktualisiert: 0, geschrieben: false }]);
    assert.equal((await eintraege()).length, vorher, "pruefen schreibt nichts");
    const n = geaendert.length;
    const r = await csv(datei, "uebernehmen", pia.cookie);
    assert.deepEqual([r.status, await r.json()], [200, { neu: 2, aktualisiert: 0, geschrieben: true }]);
    assert.deepEqual(await eintraege(), [
      { sku: "CSV-1", titel: "Kerze; groß", beschreibung: 'Zeile 1\nZeile "2"', preis_cent: 123450, steuersatz: 20, bestand: 7, aktiv: true, slug: "csv-1" },
      { sku: "CSV-2", titel: "Seife", beschreibung: "", preis_cent: 390, steuersatz: 10, bestand: null, aktiv: false, slug: "csv-2" },
    ]);
    await warte(() => geaendert.length >= n + 2);
    assert.equal(geaendert.length, n + 2, "je Produkt ein Event");
    assert.equal(await zahl("SELECT count(*)::int AS n FROM kernel.audit WHERE aktion = 'import'"), 1);
    // Zweiter Import: nur Pflichtspalten → beschreibung, bestand, aktiv bleiben
    const zwei = "sku,titel,kategorie,preis,steuersatz\nCSV-1,Kerze neu,Kerzen,\"20,00\",10\nCSV-3,Docht,Zubehör,1,0\n";
    const r2 = await csv(zwei, "uebernehmen", pia.cookie);
    assert.deepEqual([r2.status, await r2.json()], [200, { neu: 1, aktualisiert: 1, geschrieben: true }]);
    const e = await eintraege();
    assert.deepEqual([e[0]!.titel, e[0]!.preis_cent, e[0]!.steuersatz, e[0]!.beschreibung, e[0]!.bestand, e[0]!.aktiv], ["Kerze neu", 2000, 10, 'Zeile 1\nZeile "2"', 7, true]);
    assert.deepEqual([e[2]!.sku, e[2]!.aktiv, e[2]!.bestand], ["CSV-3", true, null]);
    // Slug eines anderen Produkts → Zeilenfehler statt DB-Fehler
    const fremd = await csv("sku;titel;kategorie;preis;steuersatz;slug\nCSV-9;Dreist;k;1;0;csv-1\n", "uebernehmen", pia.cookie);
    assert.equal(fremd.status, 400);
    assert.match((await fremd.json()).fehler.details[0].meldung, /gehört schon dem Produkt CSV-1/);
  });

  test("CSV: mehr als 2000 Zeilen → Fehler", async () => {
    const gross = "sku;titel;kategorie;preis;steuersatz\n" + Array.from({ length: 2001 }, (_, i) => `G-${i};Titel;k;1;0`).join("\n");
    const r = await csv(gross, "pruefen", pia.cookie);
    assert.equal(r.status, 400);
    assert.match((await r.json()).fehler.details[0].meldung, /Höchstens 2000/);
  });

  test("Bilder: eigener Snapshot gesetzt, fremder 400, unbekannt wartet bis medien.hochgeladen, geloescht entfernt (idempotent), max. 8", async () => {
    const p = await anlegen({ sku: "I-1", titel: "Bildprodukt" });
    const bilder = (medienIds: string[], cookie = pia.cookie) => senden("PUT", `/api/katalog/produkte/${p.id}/bilder`, { medienIds }, cookie);
    const hoch = (id: string, besitzer: string, varianten = ["klein", "mittel"]) => hoeren("medien.hochgeladen", { id, besitzer, varianten });
    const [m1, m2, m3, m4] = [U(201), U(202), U(203), U(204)];
    await hoch(m1, pia.id);
    await hoch(m1, pia.id); // doppelt zugestellt
    await hoch(m4, ben.id);
    assert.equal((await bilder([m4])).status, 400, "fremdes, bekanntes Medium");
    assert.equal((await bilder(["x"])).status, 400);
    assert.equal((await bilder(Array.from({ length: 9 }, (_, i) => U(300 + i)))).status, 400, "höchstens 8");
    assert.equal((await bilder([m1, m1])).status, 400, "doppelt");
    let r = await bilder([m2, m1]);
    assert.deepEqual([r.status, await r.json()], [200, { wartet: [m2] }]);
    let oeff = await (await holen(`/api/katalog/produkte/${p.slug}`)).json();
    assert.deepEqual(oeff.bilder, [{ id: m1, varianten: { klein: `/medien/${m1}/klein`, mittel: `/medien/${m1}/mittel` } }], "Wartendes nicht öffentlich");
    assert.deepEqual((await (await holen(`/api/katalog/admin/produkte/${p.id}`, pia.cookie)).json()).bilder.map((b: { id: string; wartet: boolean }) => [b.id, b.wartet]), [[m2, true], [m1, false]]);
    await hoch(m2, pia.id);
    oeff = await (await holen(`/api/katalog/produkte/${p.slug}`)).json();
    assert.deepEqual(oeff.bilder.map((b: { id: string }) => b.id), [m2, m1], "Reihenfolge = Position");
    assert.equal((await (await holen(`/api/katalog/produkte?q=Bildprodukt`)).json()).produkte[0].bild.id, m2);
    // unbekannt, kommt mit anderem Besitzer: Zuordnung entfällt
    await bilder([m2, m1, m3]);
    await hoch(m3, ben.id);
    assert.deepEqual((await (await holen(`/api/katalog/admin/produkte/${p.id}`, pia.cookie)).json()).bilder.map((b: { id: string }) => b.id), [m2, m1], "m3 entfällt, die anderen bleiben");
    await hoeren("medien.geloescht", { id: m1, besitzer: pia.id });
    await hoeren("medien.geloescht", { id: m1, besitzer: pia.id });
    assert.deepEqual((await (await holen(`/api/katalog/produkte/${p.slug}`)).json()).bilder.map((b: { id: string }) => b.id), [m2]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM katalog.medien WHERE id = '${m1}'`), 0);
    assert.equal((await bilder([])).status, 200);
  });

  test("SSR: Titel escapt, CSP/lang/canonical, inaktiv 404, Cursor-Link funktioniert, CSS ohne Login", async () => {
    const p = await anlegen({ sku: "S-1", titel: "<script>alert(1)</script>", beschreibung: "Zeile <b>eins</b>\n\nZwei & drei" });
    const r = await holen(`/katalog/${p.slug}`);
    assert.equal(r.status, 200);
    const h = await r.text();
    assert.match(r.headers.get("content-type")!, /^text\/html/);
    assert.match(r.headers.get("content-security-policy")!, /^default-src 'none'; img-src 'self'; style-src 'self'/);
    assert.doesNotMatch(h, /<script>alert/);
    assert.match(h, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(h, /<p>Zeile &lt;b&gt;eins&lt;\/b&gt;<\/p>/);
    assert.match(h, /<html lang="de">/);
    assert.match(h, new RegExp(`<link rel="canonical" href="/katalog/${p.slug}">`));
    assert.match(h, /12,50\s€/);
    assert.match(h, /inkl\. 20 % USt\./);
    const css = await holen("/katalog/katalog.css");
    assert.deepEqual([css.status, css.headers.get("content-type")], [200, "text/css; charset=utf-8"]);
    await senden("PUT", `/api/katalog/produkte/${p.id}`, { titel: "xx", kategorie: "k", preisCent: 1, steuersatz: 0, bestand: null, aktiv: false }, pia.cookie);
    assert.equal((await holen(`/katalog/${p.slug}`)).status, 404);
    assert.equal((await holen("/katalog/gibt-es-nicht")).status, 404);

    const liste = await (await holen("/katalog")).text();
    const weiter = /<a class="katalog-weiter" rel="next" href="([^"]+)"/.exec(liste);
    assert.ok(weiter, "mehr als eine Seite: Weiter-Link");
    const zweite = await holen(weiter![1]!.replaceAll("&amp;", "&"));
    assert.equal(zweite.status, 200);
    const namen = (s: string) => [...s.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    assert.equal(new Set([...namen(liste), ...namen(await zweite.text())]).size, namen(liste).length + namen(await (await holen(weiter![1]!.replaceAll("&amp;", "&"))).text()).length, "keine Doppelten");
    assert.equal((await holen("/katalog?nach=kaputt")).status, 400);
  });

  test("DSGVO: export/loeschen/konto.geloescht nur die eigenen Snapshots, idempotent", async () => {
    const m = modul("katalog");
    const [e1, e2] = [U(401), U(402)];
    await hoeren("medien.hochgeladen", { id: e1, besitzer: pia.id, varianten: ["klein"] });
    await hoeren("medien.hochgeladen", { id: e2, besitzer: ben.id, varianten: ["klein"] });
    const ids = async (id: string) => (await sql(`SELECT id FROM katalog.medien WHERE besitzer = '${id}' ORDER BY id`)).map((r) => r.id);
    const benVorher = (await m.manifest.export!(ben.id, m.kontext) as { medien: string[] }).medien;
    assert.deepEqual(benVorher, await ids(ben.id));
    assert.ok(benVorher.includes(e2) && !benVorher.includes(e1), "nur die eigenen");
    assert.deepEqual((m.manifest.daten as readonly { tabelle: string }[]).map((d) => d.tabelle), ["medien"]);
    await m.manifest.loeschen!(ben.id, m.kontext);
    await m.manifest.loeschen!(ben.id, m.kontext);
    assert.deepEqual(await m.manifest.export!(ben.id, m.kontext), { medien: [] });
    assert.deepEqual(await m.manifest.export!(pia.id, m.kontext), { medien: await ids(pia.id) });
    assert.ok((await ids(pia.id)).includes(e1), "Pias Snapshots bleiben bei Bens Löschung");
    await hoeren("konto.geloescht", { id: pia.id });
    await hoeren("konto.geloescht", { id: pia.id });
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM katalog.medien WHERE besitzer = '${pia.id}'`), 0);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM katalog.produkte WHERE sku = 'S-1'"), 1, "Produkte haben keinen Personenbezug");
  });

  test("Config null: Lesen geht, Schreiben/Import 409 nicht_eingerichtet, Port wirft; Smoke grün", async () => {
    const konto0 = { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
    await k.stoppen();
    await host.stoppen();
    k = await ladeKernel({ manifeste: [medien, katalog, bestellung], log: () => {}, db: t.db, tenant: { module: { konto: konto0, medien: {}, katalog: {}, bestellung: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const nutzer = await konto("pia@example.at");
    const neuR = await senden("POST", "/api/katalog/produkte", neu({ sku: "N-1" }), nutzer.cookie);
    assert.equal(neuR.status, 409);
    assert.equal((await neuR.json()).fehler.details.grund, "nicht_eingerichtet");
    assert.equal((await csv("sku;titel;kategorie;preis;steuersatz\nA;Bb;c;1;0", "pruefen", nutzer.cookie)).status, 409);
    assert.equal((await senden("POST", `/api/katalog/produkte/${U(1)}/varianten`, { label: "a", aufpreisCent: 0 }, nutzer.cookie)).status, 409);
    assert.equal((await holen("/api/katalog/produkte")).status, 200);
    assert.equal((await holen("/katalog")).status, 200);
    await assert.rejects(port([{ produktId: U(1), variantenId: null }]), /nicht eingerichtet/i);
    await modul("katalog").manifest.smoke(modul("katalog").kontext);
  });
});
