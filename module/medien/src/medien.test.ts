import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import medien, { type MedienConfig } from "./index";
import { DateiSpeicher } from "./speicher";

const ID = "0b8f5c1e-1111-4222-8333-444455556666";

describe("medien: Speicher datei", () => {
  const wurzel = mkdtempSync(join(tmpdir(), "medien-speicher-"));
  after(() => rmSync(wurzel, { recursive: true, force: true }));
  const s = new DateiSpeicher(join(wurzel, "m"));

  test("schreiben, lesen, löschen; fehlende Datei = null, doppelt löschen geht", async () => {
    await s.pruefe();
    await s.schreiben(ID, "klein", Buffer.from("abc"));
    assert.equal((await s.lesen(ID, "klein"))?.toString(), "abc");
    assert.equal(await s.lesen(ID, "gross"), null);
    await s.loeschen(ID, ["klein"]);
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
    await assert.rejects(ladeKernel({ manifeste: [medien], tenant: { module: { medien: { typen: ["text/html"] } } }, env: {}, log: () => {} }), /medien/);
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
    t = await testDb("medien_test", ["konto", "medien"]);
    k = await ladeKernel({
      manifeste: [medien], tenant: { module: { medien: { speicher: { art: "datei", pfad: wurzel } } } },
      env: {}, db: t.db, queue: false, log: () => {},
    });
    ctx = k.module.find((m) => m.manifest.name === "medien")!.kontext as ModulKontext<MedienConfig>;
    host = erstelleHost({ router: k.router, log: () => {} });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    rmSync(wurzel, { recursive: true, force: true });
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
    assert.ok(!readdirSync(wurzel).includes(meins));
    assert.equal((await fetch(`${basis}/medien/${fremd}/klein`)).status, 200);
  });
});
