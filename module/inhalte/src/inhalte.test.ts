import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { ModulKontext } from "@mylib/kernel";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import inhalte from "./index";
import { BLOCK_TYPEN, bloeckeSchema } from "./bloecke";

const DATEN = {
  "inhalte.text": { titel: "Über uns", text: "Seit 1998 am Platz." },
  "inhalte.bild": { src: "/bilder/ofen.webp", alt: "Holzofen mit Feuer" },
  "inhalte.galerie": { bilder: [{ src: "https://cdn.example.at/a.webp", alt: "Tisch", beschriftung: "Gastgarten" }] },
  "inhalte.speisekarte": {
    titel: "Karte", allergene: [{ code: "A", label: "Gluten" }, { code: "G", label: "Milch" }],
    kategorien: [{ titel: "Pizza", spalten: ["klein", "groß"], gerichte: [{ name: "Margherita", preisCent: [900, 1200], allergene: ["A", "G"] }, { name: "Brot", preisCent: 400 }] }],
  },
  "inhalte.buehne3d": { szene: "hocker", label: "Hocker aus Eiche, 3D", schritte: [{ ueberzeile: "Werkraum", titel: "Ein Hocker.", hinweis: "Versand in 2 Tagen", liste: ["Eiche"], fakten: [{ label: "Höhe", wert: "45 cm" }] }] },
  "inhalte.fakten": { titel: "Details", eintraege: [{ label: "Gewicht", wert: "410 g" }] },
  "inhalte.fotobuehne": { bilder: [{ src: "/buehne/1.webp", alt: "Pizza" }, { src: "/buehne/2.webp", alt: "Ofen" }], ueberzeile: "Pizzeria", titel: "Willkommen.", deko: { src: "/logo.svg", alt: "" } },
} as const;
const b = <T extends keyof typeof DATEN>(typ: T, daten: unknown = DATEN[typ]) => ({ typ, daten });
const BEISPIEL = {
  text: b("inhalte.text"), bild: b("inhalte.bild"), galerie: b("inhalte.galerie"),
  speisekarte: b("inhalte.speisekarte"), buehne3d: b("inhalte.buehne3d"), fakten: b("inhalte.fakten"), fotobuehne: b("inhalte.fotobuehne"),
};

const fehler = (bloecke: unknown[], erlaubt?: Parameters<typeof bloeckeSchema>[0]) => {
  const r = bloeckeSchema(erlaubt).safeParse(bloecke);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("Block-Schemas", () => {
  test("je Block-Typ ein gültiges Beispiel; alle Typen abgedeckt", () => {
    assert.deepEqual(Object.keys(DATEN).sort(), [...BLOCK_TYPEN].sort());
    assert.deepEqual(fehler(Object.values(BEISPIEL)), []);
  });

  test("unbekannter Block-Typ und nicht erlaubter Typ → Fehler am Typ", () => {
    assert.match(fehler([BEISPIEL.text, { typ: "inhalte.video", daten: { src: "/x.mp4" } }]).join(), /^1\.typ: Block-Typ "inhalte.video" unbekannt/);
    assert.match(fehler([{ typ: "text", daten: DATEN["inhalte.text"] }]).join(), /^0\.typ:/);
    assert.match(fehler([{ daten: {} }]).join(), /^0\.typ:/);
    assert.match(fehler([{ ...BEISPIEL.text, titel: "neben daten" }]).join(), /titel/);
    assert.match(fehler([BEISPIEL.galerie], ["inhalte.text", "inhalte.bild"]).join(), /^0\.typ: Block-Typ "inhalte.galerie" unbekannt oder nicht erlaubt/);
  });

  test("Felder: unbekanntes Feld, leerer Text, Pfad des Fehlers im Block", () => {
    assert.match(fehler([b("inhalte.text", { ...DATEN["inhalte.text"], farbe: "rot" })]).join(), /farbe/);
    assert.match(fehler([b("inhalte.text", { text: "  " })]).join(), /^0\.daten\.text:/);
    assert.match(fehler([BEISPIEL.text, b("inhalte.galerie", { bilder: [] })]).join(), /^1\.daten\.bilder:/);
    assert.match(fehler([{ typ: "inhalte.text" }]).join(), /^0\.daten/);
  });

  test("Bildquelle nur Pfad unter / oder https", () => {
    for (const src of ["javascript:alert(1)", "data:image/png;base64,AA", "//boese.example/x.png", "http://x.example/a.png", "bild.png", "/a\" onerror=\"x"]) {
      assert.notDeepEqual(fehler([b("inhalte.bild", { src, alt: "" })]), [], src);
    }
  });

  test("Speisekarte: Allergen ohne Legende, doppelter Code, Preise ohne Spalten", () => {
    const k = DATEN["inhalte.speisekarte"];
    const sk = (d: unknown) => fehler([b("inhalte.speisekarte", d)]).join();
    assert.match(sk({ ...k, allergene: [{ code: "A", label: "Gluten" }] }), /Allergen 'G' fehlt in der Legende/);
    assert.match(sk({ ...k, allergene: [...k.allergene, { code: "A", label: "doppelt" }] }), /Allergen-Code doppelt/);
    assert.match(sk({ ...k, kategorien: [{ titel: "Pizza", gerichte: [{ name: "M", preisCent: [900, 1200] }] }] }), /preisCent: Mehrere Preise/);
  });
});

describe("Block-Schemas U-s1: Anker, Fotobühne, Speisekarte-Filter", () => {
  test("Fotobühne: 0 Bilder und javascript:-Quelle werden abgelehnt", () => {
    const f = DATEN["inhalte.fotobuehne"];
    assert.match(fehler([b("inhalte.fotobuehne", { ...f, bilder: [] })]).join(), /^0\.daten\.bilder:/);
    assert.notDeepEqual(fehler([b("inhalte.fotobuehne", { ...f, bilder: [{ src: "javascript:alert(1)", alt: "" }] })]), []);
    assert.notDeepEqual(fehler([b("inhalte.fotobuehne", { ...f, bilder: Array.from({ length: 11 }, () => ({ src: "/a.webp", alt: "" })) })]), []);
  });

  test("Anker: gültig, doppelt → Fehler am Feld, falsches Format → Fehler", () => {
    assert.deepEqual(fehler([{ ...BEISPIEL.text, anker: "karte" }, { ...BEISPIEL.galerie, anker: "galerie-2" }]), []);
    assert.match(fehler([{ ...BEISPIEL.text, anker: "karte" }, { ...BEISPIEL.galerie, anker: "karte" }]).join(), /^1\.anker: Anker 'karte' kommt auf der Seite doppelt vor/);
    for (const a of ["Karte", "1karte", "a b", "a\"b", "-x", "x".repeat(42)]) assert.match(fehler([{ ...BEISPIEL.text, anker: a }]).join(), /^0\.anker:/, a);
  });

  test("Speisekarte: filter, ueberzeile, text angenommen; Galerie/Fakten/Text mit ueberzeile", () => {
    const k = DATEN["inhalte.speisekarte"];
    assert.deepEqual(fehler([b("inhalte.speisekarte", { ...k, filter: true, ueberzeile: "Karte", text: "Beispiele" })]), []);
    assert.notDeepEqual(fehler([b("inhalte.speisekarte", { ...k, filter: "ja" })]), []);
    assert.deepEqual(fehler([b("inhalte.galerie", { ...DATEN["inhalte.galerie"], ueberzeile: "Galerie", text: "Fotos" }), b("inhalte.fakten", { ...DATEN["inhalte.fakten"], ueberzeile: "Zeiten" }), b("inhalte.text", { ...DATEN["inhalte.text"], ueberzeile: "Hallo" })]), []);
  });
});

describe("Manifest und Struktur", () => {
  test("Manifest ist gültig", () => {
    assert.deepEqual(pruefeManifest(inhalte), []);
  });

  test("kein Import aus anderen Modulen (k14)", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });

  test("Config: unbekannter Block-Typ bricht den Start ab", async () => {
    await assert.rejects(ladeKernel({ manifeste: [inhalte], tenant: { module: { inhalte: { bloecke: ["inhalte.video"] } } }, log: () => {} }), /inhalte[^\n]*bloecke/);
  });
});

describe("inhalte gegen Postgres", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "modul_inhalte_test";
  const TOKEN = "a".repeat(64);
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";

  before(async () => {
    t = await testDb(DB, ["konto", "inhalte"]);
    k = await ladeKernel({
      manifeste: [inhalte], log: () => {}, db: t.db, env: { SETUP_TOKEN: TOKEN }, queue: false,
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true }, inhalte: { bloecke: ["inhalte.text", "inhalte.bild", "inhalte.galerie", "inhalte.speisekarte"] } } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const owner = { email: "owner@example.at", passwort: "owner-passwort-1" };
    const json = { "content-type": "application/json" };
    assert.equal((await fetch(`${url}/api/konto/setup`, { method: "POST", headers: { ...json, "x-setup-token": TOKEN }, body: JSON.stringify(owner) })).status, 201);
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify(owner) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const put = (pfad: string, body: unknown, mitLogin = true) => fetch(`${url}/api/inhalte/seiten/${pfad}`, {
    method: "PUT", headers: { "content-type": "application/json", ...(mitLogin ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  const seite = { titel: "Start", beschreibung: "Pizzeria am Platz", bloecke: [BEISPIEL.text, BEISPIEL.speisekarte] };

  test("Speichern legt an, zweites Speichern erhöht die Version, Event in der Outbox derselben tx", async () => {
    const a = await put("start", seite);
    assert.equal(a.status, 200);
    const s1 = await a.json();
    assert.equal(s1.version, 1);
    assert.equal(s1.veroeffentlicht, false);
    assert.deepEqual(s1.bloecke, seite.bloecke);
    const s2 = await (await put("start", { ...seite, veroeffentlicht: true })).json();
    assert.equal(s2.version, 2);
    const ev = await admin("SELECT daten FROM kernel.outbox WHERE name = 'inhalte.seite_geaendert' ORDER BY id", DB);
    assert.deepEqual(ev.rows.map((r) => r.daten), [
      { pfad: "start", version: 1, veroeffentlicht: false },
      { pfad: "start", version: 2, veroeffentlicht: true },
    ]);
    const audit = await admin("SELECT modul, akteur IS NOT NULL AS mit_akteur, aktion, ziel, details FROM kernel.audit WHERE modul = 'inhalte' ORDER BY id", DB);
    assert.deepEqual(audit.rows, [
      { modul: "inhalte", mit_akteur: true, aktion: "seite_gespeichert", ziel: "start", details: { version: 1, veroeffentlicht: false } },
      { modul: "inhalte", mit_akteur: true, aktion: "seite_gespeichert", ziel: "start", details: { version: 2, veroeffentlicht: true } },
    ]);
  });

  test("unbekannter und vom Mandanten nicht erlaubter Block-Typ → 400, nichts gespeichert, kein Event", async () => {
    const vorher = (await admin("SELECT count(*)::int AS n FROM kernel.outbox", DB)).rows[0].n;
    for (const x of [{ typ: "inhalte.video", daten: {} }, BEISPIEL.buehne3d]) {
      const r = await put("start", { ...seite, bloecke: [x] });
      assert.equal(r.status, 400);
      assert.match(JSON.stringify(await r.json()), /Block-Typ/);
    }
    assert.equal((await admin("SELECT version FROM inhalte.seiten WHERE pfad = 'start'", DB)).rows[0].version, 2);
    assert.equal((await admin("SELECT count(*)::int AS n FROM kernel.outbox", DB)).rows[0].n, vorher);
    assert.equal((await admin("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'inhalte'", DB)).rows[0].n, 2, "abgelehnt = kein Audit");
  });

  test("Pfad prüfen, ohne Login 401, Admin-Lesen", async () => {
    assert.equal((await put("Gross", seite)).status, 400);
    assert.equal((await put("start", seite, false)).status, 401);
    assert.equal((await fetch(`${url}/api/inhalte/admin/seiten`)).status, 401);
    const liste = await (await fetch(`${url}/api/inhalte/admin/seiten`, { headers: { cookie } })).json();
    assert.equal(liste.startseite, "start");
    assert.deepEqual(liste.seiten.map((s: { pfad: string }) => s.pfad), ["start"]);
    assert.equal((await fetch(`${url}/api/inhalte/admin/seiten/fehlt`, { headers: { cookie } })).status, 404);
    assert.equal((await (await fetch(`${url}/api/inhalte/admin/seiten/start`, { headers: { cookie } })).json()).beschreibung, "Pizzeria am Platz");
  });

  const ctx = () => k.module.find((m) => m.manifest.name === "inhalte")!.kontext as ModulKontext<any>;
  const port = (name: string, ein: unknown) => (inhalte.ports as Record<string, { ein: { parse(x: unknown): unknown }; fn(e: unknown, c: unknown): unknown }>)[name]!.fn((inhalte.ports as any)[name].ein.parse(ein), ctx());

  test("Ports: Schema nur für erlaubte Typen, Prüfung mit denselben Fehlerpfaden wie der PUT, Lesen", async () => {
    const s = await port("bloecke_schema", {}) as { typen: { typ: string; titel: string; schema: { properties: Record<string, unknown> } }[] };
    assert.deepEqual(s.typen.map((x) => x.typ), ["inhalte.text", "inhalte.bild", "inhalte.galerie", "inhalte.speisekarte"]);
    assert.ok(s.typen[0]!.schema.properties.text);
    const schlecht = [BEISPIEL.text, { typ: "fremd.x", daten: {} }, BEISPIEL.buehne3d, b("inhalte.galerie", { bilder: [] })];
    const p = await port("bloecke_pruefen", { bloecke: schlecht }) as { ok: boolean; fehler: { pfad: string; meldung: string }[] };
    assert.equal(p.ok, false);
    const r = await put("pruefung", { ...seite, bloecke: schlecht });
    assert.equal(r.status, 400);
    const details = (await r.json()).fehler.details as { pfad: string }[];
    assert.deepEqual(p.fehler.map((f) => f.pfad).sort(), details.map((d) => d.pfad.replace(/^bloecke\./, "")).sort());
    assert.deepEqual(await port("bloecke_pruefen", { bloecke: seite.bloecke }), { ok: true });
    assert.deepEqual((await port("seiten", {}) as unknown[]).length, 1);
    assert.equal(await port("seite_lesen", { pfad: "fehlt" }), null);
    assert.equal(((await port("seite_lesen", { pfad: "start" })) as { titel: string }).titel, "Start");
  });

  test("hört studio.freigegeben: veröffentlicht, idempotent; ungültige Blöcke → Audit freigabe_abgelehnt ohne throw", async () => {
    const hoeren = inhalte.events!.hoert!["studio.freigegeben"]!;
    const ev = { art: "seite", pfad: "ueber-uns", version: 7, titel: "Über uns", beschreibung: "", bloecke: [BEISPIEL.text] };
    await hoeren(ev, ctx());
    await hoeren(ev, ctx());
    const z = (await admin("SELECT version, veroeffentlicht FROM inhalte.seiten WHERE pfad = 'ueber-uns'", DB)).rows;
    assert.deepEqual(z, [{ version: 1, veroeffentlicht: true }]);
    await hoeren({ ...ev, titel: "Neu" }, ctx());
    assert.equal((await admin("SELECT version FROM inhalte.seiten WHERE pfad = 'ueber-uns'", DB)).rows[0].version, 2);
    const vorher = (await admin("SELECT count(*)::int AS n FROM inhalte.seiten", DB)).rows[0].n;
    await hoeren({ ...ev, pfad: "boese", bloecke: [{ typ: "fremd.x", daten: {} }] }, ctx());
    await hoeren({ ...ev, pfad: "boese2", bloecke: [BEISPIEL.buehne3d] }, ctx());
    await hoeren({ unsinn: true }, ctx());
    assert.equal((await admin("SELECT count(*)::int AS n FROM inhalte.seiten", DB)).rows[0].n, vorher);
    const a = await admin("SELECT aktion, ziel FROM kernel.audit WHERE modul = 'inhalte' AND aktion = 'freigabe_abgelehnt' ORDER BY id", DB);
    assert.deepEqual(a.rows, [{ aktion: "freigabe_abgelehnt", ziel: "boese" }, { aktion: "freigabe_abgelehnt", ziel: "boese2" }, { aktion: "freigabe_abgelehnt", ziel: null }]);
  });

  test("Modul-Rolle darf nur ins eigene Schema; smoke grün", async () => {
    await assert.rejects(admin("SET ROLE inhalte; SELECT * FROM konto.nutzer", DB), /permission denied/);
    const bericht = await k.smoke();
    assert.equal(bericht.ok, true, JSON.stringify(bericht));
  });
});
