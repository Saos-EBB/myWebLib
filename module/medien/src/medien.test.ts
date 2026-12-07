import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import medien, { type MedienConfig } from "./index";
import { DateiSpeicher } from "./speicher";
import { erkenneTyp } from "./pruefung";
import sharp from "sharp";
import { z } from "zod";
import { defineModul } from "@mylib/kernel";

const ID = "0b8f5c1e-1111-4222-8333-444455556666";

/** Hört medien.hochgeladen, um zu prüfen, dass das Event nach dem Job ankommt. */
const gehoert: string[] = [];
const geloescht: string[] = [];
const hoerer = defineModul({
  name: "hoerer", version: "0.1.0", zweck: "Test-Hörer.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  events: { hoert: {
    "medien.hochgeladen": async (d) => { gehoert.push(z.object({ id: z.string() }).parse(d).id); },
    "medien.geloescht": async (d) => { geloescht.push(z.object({ id: z.string() }).parse(d).id); },
  } },
});

describe("medien: Speicher datei", () => {
  const wurzel = mkdtempSync(join(tmpdir(), "medien-speicher-"));
  after(() => rmSync(wurzel, { recursive: true, force: true }));
  const s = new DateiSpeicher(join(wurzel, "m"));

  test("schreiben, lesen, löschen; fehlende Datei = null, doppelt löschen geht", async () => {
    await s.pruefe();
    await s.schreiben(ID, "klein", Buffer.from("abc"));
    assert.equal((await s.lesen(ID, "klein"))?.toString(), "abc");
    assert.equal(await s.lesen(ID, "gross"), null);
    await s.schreiben(ID, "gross", Buffer.from("def"));
    await s.loeschen(ID, ["klein"]);
    assert.equal((await s.lesen(ID, "gross"))?.toString(), "def", "andere Variante bleibt");
    await s.loeschen(ID, ["klein", "gross"]);
    await s.loeschen(ID, ["klein"]);
    assert.equal(await s.lesen(ID, "klein"), null);
    assert.deepEqual(readdirSync(join(wurzel, "m")), []);
  });

  test("Pfad-Traversal in ID oder Variante wird abgewiesen", async () => {
    for (const [id, v] of [["../x", "klein"], [ID, "../../etc"], [ID, ".."], [ID, "a/b"], ["..", "x"], [ID, "Gross"], [ID, ""]]) {
      await assert.rejects(s.schreiben(id!, v!, Buffer.from("x")), /ungültig/, `${id} ${v}`);
      await assert.rejects(s.lesen(id!, v!), /ungültig/);
    }
  });
});

describe("medien: Manifest", () => {
  test("gültig und lädt ohne DB mit Standard-Config", async () => {
    assert.deepEqual(pruefeManifest(medien), []);
    const k = await ladeKernel({ manifeste: [medien], tenant: { module: { medien: {} } }, env: {}, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "medien")!.kontext as ModulKontext<MedienConfig>;
    assert.deepEqual(ctx.config.speicher, { art: "datei", pfad: "daten/medien" });
    assert.equal(ctx.config.maxBytes, 10 * 1024 * 1024);
  });

  test("falsche Config → Kernel startet nicht", async () => {
    for (const c of [{ typen: ["text/html"] }, { varianten: { original: 100 } }, { varianten: {} }, { varianten: { "A/b": 100 } }]) {
      await assert.rejects(ladeKernel({ manifeste: [medien], tenant: { module: { medien: c } }, env: {}, log: () => {} }), /medien/, JSON.stringify(c));
    }
  });

  test("Magic Bytes: jpeg, png, webp erkannt; gif, html, zu kurz nicht", async () => {
    const bild = sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } });
    assert.equal(erkenneTyp(await bild.clone().jpeg().toBuffer()), "image/jpeg");
    assert.equal(erkenneTyp(await bild.clone().png().toBuffer()), "image/png");
    assert.equal(erkenneTyp(await bild.clone().webp().toBuffer()), "image/webp");
    assert.equal(erkenneTyp(await bild.clone().gif().toBuffer()), null);
    assert.equal(erkenneTyp(Buffer.from("<html><script>alert(1)</script>")), null);
    assert.equal(erkenneTyp(Buffer.from([0xff, 0xd8, 0xff])), null);
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

describe("medien gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<MedienConfig>;
  const wurzel = mkdtempSync(join(tmpdir(), "medien-db-"));
  const BESITZER = "9c8f5c1e-1111-4222-8333-444455556666";

  before(async () => {
    t = await testDb("medien_test", ["medien", "hoerer"]);
    k = await ladeKernel({
      manifeste: [medien, hoerer],
      tenant: { module: { medien: { speicher: { art: "datei", pfad: wurzel }, maxBytes: 200_000, varianten: { klein: 100, gross: 3000 } }, hoerer: {} } },
      env: {}, db: t.db, log: () => {},
    });
    ctx = k.module.find((m) => m.manifest.name === "medien")!.kontext as ModulKontext<MedienConfig>;
    const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
      anna: { id: BESITZER, rechte: new Set(["medien.hochladen"]) },
      bert: { id: "2c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["medien.hochladen"]) },
      gast: { id: "3c8f5c1e-1111-4222-8333-444455556666", rechte: new Set() },
    };
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    rmSync(wurzel, { recursive: true, force: true });
  });

  const hoch = (wer: string, body: Buffer | string, typ = "image/jpeg") =>
    fetch(`${basis}/api/medien`, { method: "POST", headers: { "x-test": wer, "content-type": typ }, body: typeof body === "string" ? body : new Uint8Array(body) });
  async function fertig(id: string): Promise<{ status: string; varianten: Record<string, { breite: number; hoehe: number; typ: string }> }> {
    for (let i = 0; i < 200; i++) {
      const s = await (await fetch(`${basis}/api/medien/${id}`, { headers: { "x-test": "anna" } })).json();
      if (s.status !== "wartet") return s;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error("Job lief nicht");
  }

  test("Upload: 202, Job erzeugt WebP-Varianten ohne EXIF, Original weg, Event nach dem Fertigwerden", async () => {
    const jpg = await sharp({ create: { width: 400, height: 200, channels: 3, background: "blue" } })
      .withExif({ IFD0: { Copyright: "geheim", Artist: "Anna" } }).jpeg().toBuffer();
    assert.ok((await sharp(jpg).metadata()).exif, "Testbild hat EXIF");
    const r = await hoch("anna", jpg);
    assert.equal(r.status, 202);
    const { id } = await r.json();
    const s = await fertig(id);
    assert.equal(s.status, "fertig");
    assert.deepEqual(Object.keys(s.varianten).sort(), ["gross", "klein"]);
    assert.deepEqual([s.varianten.klein!.breite, s.varianten.klein!.hoehe], [100, 50]);
    assert.equal(s.varianten.gross!.breite, 400); // nie größer als das Original
    const g = await fetch(`${basis}/medien/${id}/gross`);
    assert.equal(g.headers.get("content-type"), "image/webp");
    const meta = await sharp(Buffer.from(await g.arrayBuffer())).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.exif, undefined);
    assert.equal((await fetch(`${basis}/medien/${id}/original`)).status, 404);
    assert.deepEqual(readdirSync(join(wurzel, id)).sort(), ["gross", "klein"]);
    for (let i = 0; i < 100 && !gehoert.includes(id); i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.deepEqual(gehoert, [id]);
  });

  test("Upload abgewiesen: falsche Magic Bytes 400, fremder Typ 415, zu groß 413, ohne Recht 403, ohne Login 401", async () => {
    assert.equal((await hoch("anna", "<svg onload=alert(1)>xxxxxxxxxxxx", "image/png")).status, 400);
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } }).gif().toBuffer();
    assert.equal((await hoch("anna", gif, "image/png")).status, 400);
    assert.equal((await hoch("anna", "<b>x</b>", "text/html")).status, 415);
    assert.equal((await hoch("anna", Buffer.alloc(200_001, 0xff), "image/jpeg")).status, 413);
    assert.equal((await hoch("gast", Buffer.from("x"))).status, 403);
    assert.equal((await hoch("niemand", Buffer.from("x"))).status, 401);
    const { rows } = await ctx.db!.tx(null, (c) => c.query("SELECT count(*)::int AS n FROM medien WHERE status = 'wartet'"));
    assert.equal(rows[0].n, 0);
  });

  test("Kaputtes Bild mit gültigem Kopf → Status fehler, Original gelöscht", async () => {
    const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "red" } }).png().toBuffer();
    const r = await hoch("anna", Buffer.concat([png.subarray(0, 40), Buffer.alloc(200, 7)]), "image/png");
    const { id } = await r.json();
    assert.equal((await fertig(id)).status, "fehler");
    assert.equal(await new DateiSpeicher(wurzel).lesen(id, "original"), null);
  });

  test("Status und Löschen nur für den Besitzer, sonst 404", async () => {
    const jpg = await sharp({ create: { width: 20, height: 20, channels: 3, background: "green" } }).jpeg().toBuffer();
    const { id } = await (await hoch("anna", jpg)).json();
    await fertig(id);
    const als = (wer: string, method = "GET") => fetch(`${basis}/api/medien/${id}`, { method, headers: { "x-test": wer } });
    assert.equal((await als("bert")).status, 404);
    assert.equal((await als("bert", "DELETE")).status, 404);
    assert.equal((await fetch(`${basis}/api/medien/kaputt`, { headers: { "x-test": "anna" } })).status, 404);
    assert.equal((await als("anna", "DELETE")).status, 204);
    for (let i = 0; i < 100 && !geloescht.includes(id); i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.deepEqual(geloescht.filter((x) => x === id), [id], "medien.geloescht genau einmal");
    assert.equal((await als("anna")).status, 404);
    assert.equal((await fetch(`${basis}/medien/${id}/klein`)).status, 404);
    assert.ok(!readdirSync(wurzel).includes(id));
  });

  async function lege(besitzer: string, varianten: Record<string, string>): Promise<string> {
    const { rows } = await ctx.db!.tx(null, (c) => c.query<{ id: string }>(
      "INSERT INTO medien (besitzer, typ, bytes, status, varianten) VALUES ($1, 'image/webp', 3, 'fertig', $2) RETURNING id",
      [besitzer, JSON.stringify(Object.fromEntries(Object.keys(varianten).map((v) => [v, { typ: "image/webp", bytes: 3 }])))]));
    const id = rows[0]!.id;
    for (const [v, inhalt] of Object.entries(varianten)) await new DateiSpeicher(wurzel).schreiben(id, v, Buffer.from(inhalt));
    return id;
  }

  test("smoke grün", async () => {
    const b = await k.smoke();
    assert.equal(b.ok, true, JSON.stringify(b));
  });

  test("GET /medien/:id/:variante liefert nur eingetragene Varianten, mit Typ und Sperr-Headern", async () => {
    const id = await lege(BESITZER, { klein: "abc" });
    const r = await fetch(`${basis}/medien/${id}/klein`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/webp");
    assert.match(r.headers.get("cache-control")!, /immutable/);
    assert.match(r.headers.get("content-security-policy")!, /sandbox/);
    assert.equal(await r.text(), "abc");
    // Datei liegt da, steht aber nicht in varianten (z. B. ungeprüftes Original): 404.
    await new DateiSpeicher(wurzel).schreiben(id, "original", Buffer.from("roh"));
    for (const p of [`${id}/original`, `${id}/gross`, `nicht-uuid/klein`, `${id}/..`, `${ID}/klein`]) {
      assert.equal((await fetch(`${basis}/medien/${p}`)).status, 404, p);
    }
  });

  test("Export und konto.geloescht: nur die eigenen Medien, Dateien und Zeilen weg", async () => {
    const meins = await lege(BESITZER, { klein: "a", gross: "b" });
    const fremd = await lege("1c8f5c1e-1111-4222-8333-444455556666", { klein: "c" });
    const ex = await medien.export!(BESITZER, ctx) as { id: string; dateien: string[] }[];
    assert.ok(ex.some((e) => e.id === meins && e.dateien.includes(`/medien/${meins}/gross`)));
    assert.ok(!ex.some((e) => e.id === fremd));

    await medien.events!.hoert!["konto.geloescht"]!({ id: BESITZER }, ctx);
    await medien.events!.hoert!["konto.geloescht"]!({ id: BESITZER }, ctx); // idempotent
    assert.deepEqual(await medien.export!(BESITZER, ctx), []);
    assert.equal((await fetch(`${basis}/medien/${meins}/klein`)).status, 404);
    // Zweimal gelöscht (Wiederholung), trotzdem genau ein Event; das fremde Medium bekommt keins.
    for (let i = 0; i < 400 && !geloescht.includes(meins); i++) await new Promise((ok) => setTimeout(ok, 50));
    await new Promise((ok) => setTimeout(ok, 300));
    assert.deepEqual(geloescht.filter((x) => x === meins), [meins]);
    assert.ok(!geloescht.includes(fremd));
    assert.ok(!readdirSync(wurzel).includes(meins));
    assert.equal((await fetch(`${basis}/medien/${fremd}/klein`)).status, 200);
  });
});
