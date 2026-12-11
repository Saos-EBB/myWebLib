import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { PortFehler, defineModul, erstelleHost, ladeKernel, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { Client } from "pg";
import sharp from "sharp";
import { z } from "zod";
import upload from "./index";

const gehoert: { id: string; formular: string; typ: string; groesse: number; sha256: string; besitzer: string }[] = [];
const hoerer = defineModul({
  name: "hoerer", version: "0.1.0", zweck: "Test-Hörer.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  events: { hoert: {
    "upload.hochgeladen": async (d) => {
      gehoert.push(z.object({ id: z.string(), formular: z.string(), typ: z.string(), groesse: z.number(), sha256: z.string(), besitzer: z.string() }).parse(d));
    },
  } },
});

const portNutzer = defineModul({
  name: "portnutzer", version: "0.1.0", zweck: "Test-Nutzer des Ports upload.lesen.", braucht: [], nutzt: ["upload"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

test("Manifest gültig", () => {
  assert.deepEqual(pruefeManifest(upload), []);
});

describe("upload gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  const wurzel = mkdtempSync(join(tmpdir(), "upload-db-"));
  const verz = join(wurzel, "ablage");
  const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
  const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
    anna: { id: ANNA, rechte: new Set(["upload.hochladen"]) },
    bert: { id: "2c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["upload.hochladen"]) },
    prueferin: { id: "4c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["upload.lesen"]) },
  };

  before(async () => {
    t = await testDb("upload_test", ["upload", "hoerer", "portnutzer"]);
    k = await ladeKernel({
      manifeste: [upload, hoerer, portNutzer],
      tenant: { module: { upload: {
        verzeichnis: verz, maxDateiBytes: 500_000, maxDateien: 2, maxFelder: 3, maxPixel: 1_000_000,
        formulare: { bewerbung: { endungen: ["pdf", "jpg", "jpeg", "png"] } },
      }, hoerer: {}, portnutzer: {} } },
      env: {}, db: t.db, log: () => {},
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    rmSync(wurzel, { recursive: true, force: true });
  });

  const dateien = () => (existsSync(verz) ? readdirSync(verz, { recursive: true }) : []);
  async function zeilen(): Promise<number> {
    const c = new Client({ connectionString: t.db.modulUrl.replace("://", "://mylib_migrator:mig@") });
    await c.connect();
    try { return (await c.query("SELECT count(*)::int AS n FROM upload.dateien")).rows[0].n; } finally { await c.end(); }
  }
  async function auditAbgelehnt(): Promise<number> {
    const c = new Client({ connectionString: t.db.kernelUrl });
    await c.connect();
    try { return (await c.query("SELECT count(*)::int AS n FROM kernel.audit WHERE aktion = 'upload_abgelehnt' AND modul = 'upload'")).rows[0].n; } finally { await c.end(); }
  }
  const hoch = (wer: string | null, formular: string, teile: { name: string; inhalt: Buffer | string; typ?: string }[], felder: Record<string, string> = {}) => {
    const f = new FormData();
    for (const [n, v] of Object.entries(felder)) f.append(n, v);
    for (const d of teile) f.append("datei", new Blob([typeof d.inhalt === "string" ? d.inhalt : new Uint8Array(d.inhalt)], { type: d.typ ?? "application/octet-stream" }), d.name);
    return fetch(`${basis}/api/upload/${formular}`, { method: "POST", headers: wer ? { "x-test": wer } : {}, body: f });
  };
  const lade = (wer: string | null, id: string) => fetch(`${basis}/api/upload/dateien/${id}`, { headers: wer ? { "x-test": wer } : {} });
  const pdfHoch = async (wer = "anna") => {
    const r = await hoch(wer, "bewerbung", [{ name: "cv.pdf", inhalt: PDF, typ: "application/pdf" }]);
    assert.equal(r.status, 201);
    return (await r.json()).dateien[0] as { id: string; name: string; typ: string; groesse: number };
  };

  test("gültiges PDF → 201, Event upload.hochgeladen mit Metadaten", async () => {
    const d = await pdfHoch();
    assert.equal(d.typ, "application/pdf");
    assert.equal(d.groesse, PDF.length);
    for (let i = 0; i < 100 && !gehoert.some((e) => e.id === d.id); i++) await new Promise((ok) => setTimeout(ok, 50));
    const e = gehoert.find((x) => x.id === d.id)!;
    assert.ok(e);
    assert.equal(e.formular, "bewerbung");
    assert.equal(e.besitzer, ANNA);
    assert.equal(e.groesse, PDF.length);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
  });

  test("zu groß → 413, danach weder DB-Zeile noch Datei, Audit-Eintrag", async () => {
    const vorher = await zeilen(), dateienVorher = dateien().length, auditVorher = await auditAbgelehnt();
    const gross = Buffer.concat([PDF, Buffer.alloc(600_000, 0x20)]);
    const r = await hoch("anna", "bewerbung", [{ name: "gross.pdf", inhalt: gross, typ: "application/pdf" }]);
    assert.equal(r.status, 413);
    assert.equal(await zeilen(), vorher);
    assert.equal(dateien().length, dateienVorher);
    assert.equal(await auditAbgelehnt(), auditVorher + 1);
  });

  test("zu viele Dateien → 413, nichts gespeichert", async () => {
    const vorher = await zeilen(), dateienVorher = dateien().length;
    const r = await hoch("anna", "bewerbung", [1, 2, 3].map((i) => ({ name: `d${i}.pdf`, inhalt: PDF, typ: "application/pdf" })));
    assert.equal(r.status, 413);
    assert.equal(await zeilen(), vorher);
    assert.equal(dateien().length, dateienVorher);
  });

  test("zu viele Felder → 413", async () => {
    const r = await hoch("anna", "bewerbung", [{ name: "cv.pdf", inhalt: PDF }], { a: "1", b: "2", c: "3", d: "4", e: "5" });
    assert.equal(r.status, 413);
  });

  test("bild.png mit Skript-Inhalt → 415, nichts gespeichert, Audit", async () => {
    const vorher = await zeilen(), dateienVorher = dateien().length, auditVorher = await auditAbgelehnt();
    const r = await hoch("anna", "bewerbung", [{ name: "bild.png", inhalt: "<script>alert(1)</script>", typ: "image/png" }]);
    assert.equal(r.status, 415);
    assert.equal(await zeilen(), vorher);
    assert.equal(dateien().length, dateienVorher);
    assert.equal(await auditAbgelehnt(), auditVorher + 1);
  });

  test("Endung nicht in der Allowlist → 415; unbekanntes Formular → 404", async () => {
    assert.equal((await hoch("anna", "bewerbung", [{ name: "x.exe", inhalt: PDF }])).status, 415);
    assert.equal((await hoch("anna", "bewerbung", [{ name: "x.html", inhalt: "<b>x</b>" }])).status, 415);
    assert.equal((await hoch("anna", "gibtsnicht", [{ name: "cv.pdf", inhalt: PDF }])).status, 404);
  });

  test("PDF-Endung mit PNG-Inhalt (Magic Bytes passen nicht) → 415", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } }).png().toBuffer();
    assert.equal((await hoch("anna", "bewerbung", [{ name: "falsch.pdf", inhalt: png }])).status, 415);
  });

  test("JPEG mit EXIF → 201, gespeicherte Datei ohne EXIF", async () => {
    const jpg = await sharp({ create: { width: 40, height: 30, channels: 3, background: "blue" } })
      .withExif({ IFD0: { Copyright: "geheim", Artist: "Anna" } }).jpeg().toBuffer();
    assert.ok((await sharp(jpg).metadata()).exif, "Testbild hat EXIF");
    const r = await hoch("anna", "bewerbung", [{ name: "foto.jpg", inhalt: jpg, typ: "image/jpeg" }]);
    assert.equal(r.status, 201);
    const d = (await r.json()).dateien[0];
    const g = await lade("anna", d.id);
    assert.equal(g.status, 200);
    const meta = await sharp(Buffer.from(await g.arrayBuffer())).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.exif, undefined);
  });

  test("Pixel-Bombe (10000×10000 PNG) → 415, nichts gespeichert", async () => {
    const bombe = await sharp({ create: { width: 10000, height: 10000, channels: 3, background: "white" } }).png({ compressionLevel: 9 }).toBuffer();
    assert.ok(bombe.length < 500_000, `Bombe ${bombe.length} Bytes, muss unter maxDateiBytes liegen`);
    assert.ok(10000 * 10000 > 1_000_000, "Pixel über maxPixel");
    const vorher = await zeilen(), dateienVorher = dateien().length;
    const r = await hoch("anna", "bewerbung", [{ name: "bombe.png", inhalt: bombe, typ: "image/png" }]);
    assert.equal(r.status, 415);
    assert.equal(await zeilen(), vorher);
    assert.equal(dateien().length, dateienVorher);
  });

  test("Dateiname ../../x.pdf: gespeichert, Pfad = UUID, nichts außerhalb", async () => {
    const vorherAussen = readdirSync(wurzel).sort();
    const r = await hoch("anna", "bewerbung", [{ name: "../../x.pdf", inhalt: PDF, typ: "application/pdf" }]);
    assert.equal(r.status, 201);
    const d = (await r.json()).dateien[0];
    const alle = dateien().map(String);
    assert.ok(alle.includes(d.id), `Datei heißt wie die id: ${alle.join(",")}`);
    assert.match(d.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.ok(alle.every((n) => !n.includes("x.pdf")), "Originalname nie im Pfad");
    assert.deepEqual(readdirSync(wurzel).sort(), vorherAussen);
    assert.ok(!existsSync(join(wurzel, "x.pdf")) && !existsSync(join(wurzel, "..", "x.pdf")));
    const g = await lade("anna", d.id);
    assert.equal(g.status, 200);
    assert.ok(!(g.headers.get("content-disposition") ?? "").includes(".."), "Dateiname im Header bereinigt");
  });

  test("Download-Header: attachment, nosniff, Content-Type, Inhalt", async () => {
    const d = await pdfHoch();
    const g = await lade("anna", d.id);
    assert.equal(g.status, 200);
    assert.match(g.headers.get("content-disposition")!, /^attachment/);
    assert.equal(g.headers.get("x-content-type-options"), "nosniff");
    assert.equal(g.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await g.arrayBuffer()), PDF);
  });

  test("ohne Login → 401 (Upload und Download)", async () => {
    const d = await pdfHoch();
    assert.equal((await hoch(null, "bewerbung", [{ name: "cv.pdf", inhalt: PDF }])).status, 401);
    assert.equal((await lade(null, d.id)).status, 401);
  });

  test("fremder Nutzer ohne upload.lesen → 404; Besitzer und upload.lesen → 200", async () => {
    const d = await pdfHoch("anna");
    assert.equal((await lade("bert", d.id)).status, 404);
    assert.equal((await lade("anna", d.id)).status, 200);
    assert.equal((await lade("prueferin", d.id)).status, 200);
    assert.equal((await lade("anna", "00000000-0000-4000-8000-000000000000")).status, 404);
  });

  test("Upload ohne Recht upload.hochladen → 403", async () => {
    assert.equal((await hoch("prueferin", "bewerbung", [{ name: "cv.pdf", inhalt: PDF }])).status, 403);
  });

  describe("Port upload.lesen", () => {
    const ports = () => (k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports.upload.lesen as (e: unknown) => Promise<any>;

    test("liefert genau die gespeicherten Bytes und Metadaten", async () => {
      const d = await pdfHoch("anna");
      const r = await ports()({ id: d.id });
      assert.ok(Buffer.isBuffer(r.bytes));
      assert.ok(r.bytes.equals(PDF));
      const c = new Client({ connectionString: t.db.modulUrl.replace("://", "://mylib_migrator:mig@") });
      await c.connect();
      let z: any;
      try { z = (await c.query("SELECT * FROM upload.dateien WHERE id = $1", [d.id])).rows[0]; } finally { await c.end(); }
      assert.equal(createHash("sha256").update(r.bytes).digest("hex"), z.sha256);
      assert.equal(r.sha256, z.sha256);
      assert.equal(r.id, d.id);
      assert.equal(r.formular, "bewerbung");
      assert.equal(r.originalname, "cv.pdf");
      assert.equal(r.typ, "application/pdf");
      assert.equal(r.groesse, PDF.length);
      assert.equal(r.besitzer, ANNA);
    });

    test("unbekannte UUID → null", async () => {
      assert.equal(await ports()({ id: "00000000-0000-4000-8000-000000000000" }), null);
    });

    test("keine UUID → PortFehler", async () => {
      for (const ein of [{ id: "../../etc/passwd" }, { id: 5 }, {}, null]) {
        await assert.rejects(() => ports()(ein), (e: unknown) => e instanceof PortFehler, JSON.stringify(ein));
      }
    });
  });
});
