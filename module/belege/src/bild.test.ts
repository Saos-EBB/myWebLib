import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import belege from "./index";
const DB = "belege_test";
const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  anna: { id: ANNA, rechte: new Set(["upload.hochladen"]) },
  pruefer: { id: "4c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["belege.pruefen", "upload.lesen"]) },
  export: { id: "5c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["belege.exportieren"]) },
};

// ---- Test-Dokumente -------------------------------------------------------------------------------------------

function pdfBauen(fuell: (d: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((ok, fehler) => {
    const d = new PDFDocument({ compress: false });
    const teile: Buffer[] = [];
    d.on("data", (c: Buffer) => teile.push(c));
    d.on("end", () => ok(Buffer.concat(teile)));
    d.on("error", fehler);
    fuell(d);
    d.end();
  });
}

const textPdf = (zeilen: string[]) => pdfBauen((d) => { for (const z of zeilen) d.text(z); });
const scanPdf = async () => {
  const bild = await sharp({ create: { width: 60, height: 40, channels: 3, background: "grey" } }).png().toBuffer();
  return pdfBauen((d) => { d.image(bild, 20, 20, { width: 120 }); });
};
const pngBild = () => sharp({ create: { width: 30, height: 20, channels: 3, background: "white" } }).png().toBuffer();

const beleg = (o: Partial<Record<string, unknown>> = {}) => ({
  lieferant: "Muster Lieferant GmbH", rechnungsnummer: "RE-2025-001", datum: "2025-03-15",
  netto_cent: 10000, ust_cent: 2000, brutto_cent: 12000, waehrung: "EUR", uid: "ATU12345678", ...o,
});

// ---- Fake-Modul upload (kein Import zwischen Modulen): Port lesen aus Speicher, Event upload.hochgeladen ----------

interface FakeDatei { id: string; formular: string; originalname: string; typ: string; groesse: number; sha256: string; besitzer: string; bytes: Buffer }
const speicher = new Map<string, FakeDatei>();
const upload = defineModul({
  name: "upload", version: "0.1.0", zweck: "Test-Ersatz für upload.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  events: { sendet: { "upload.hochgeladen": z.any() } },
  ports: { lesen: {
    ein: z.object({ id: z.string().uuid() }).strict(),
    aus: z.any(),
    fn: async (ein: { id: string }) => speicher.get(ein.id) ?? null,
  } },
});

// ---- Fake-Ollama ----------------------------------------------------------------------------------------------


/*
 * Akzeptanztests A5v (Belege Stufe 3, Bildmodell). Black-Box über HTTP, Fake-Ollama, DB-Abfragen.
 * Bilder entstehen zur Laufzeit mit sharp (keine fremden Dateien).
 * Annahmen: Detail-JSON enthält `grund` (Spalte beleg.grund); Config `bildModell`, `bildTimeoutMs`;
 * nach `k.queue.verteilen()` + Warten läuft der Job `belege-bild` (ein Job gleichzeitig).
 */

const jpgBild = () => sharp({ create: { width: 30, height: 20, channels: 3, background: "white" } }).jpeg().toBuffer();

interface Aufruf { url: string; body: any }
let aufrufe: Aufruf[] = [];
let antworten: string[] = [];
let verzoegerungMs = 0;
let aktiv = 0;
let maxAktiv = 0;
let ollama: Server;
let ollamaUrl: string;

async function starteOllama() {
  ollama = createServer((req, res) => {
    const teile: Buffer[] = [];
    req.on("data", (c) => teile.push(c));
    req.on("end", () => {
      aufrufe.push({ url: req.url ?? "", body: JSON.parse(Buffer.concat(teile).toString("utf8")) });
      const content = antworten.shift() ?? "";
      aktiv++; maxAktiv = Math.max(maxAktiv, aktiv);
      let fertig = false;
      const ende = () => { if (!fertig) { fertig = true; aktiv--; } };
      res.on("close", ende);
      setTimeout(() => {
        if (res.destroyed) return;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ message: { role: "assistant", content }, done: true }));
      }, verzoegerungMs);
    });
  });
  await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
const erste = (x: any): any => (Array.isArray(x) ? x : x && typeof x === "object" && !("id" in x) ? Object.values(x).find(Array.isArray) ?? x : x);
const einzeln = (x: any): any => (x && typeof x === "object" && !("id" in x) && Object.values(x).length === 1 ? Object.values(x)[0] : x);

describe("belege Bildmodell gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;

  before(async () => {
    await starteOllama();
    t = await testDb("belege_bild_test", ["upload", "belege"]);
    k = await ladeKernel({
      manifeste: [upload, belege],
      tenant: { module: {
        upload: {},
        belege: { formular: "belege", modell: "text-modell", bildModell: "bild-modell", bildTimeoutMs: 400, ollamaUrl, csv: { spalten: ["rechnungsnummer", "lieferant", "datum", "brutto_cent"], trennzeichen: ";" } },
      } },
      env: {}, db: t.db, log: () => {},
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
    await new Promise<void>((r) => ollama?.close(() => r()));
  });

  const ctxUpload = () => k.module.find((m) => m.manifest.name === "upload")!.kontext as ModulKontext<any>;
  const kopf = (wer: string): Record<string, string> => ({ "x-test": wer });
  const hoch = async (inhalt: Buffer, name: string, typ: string) => {
    const d: FakeDatei = { id: randomUUID(), formular: "belege", originalname: name, typ, groesse: inhalt.length, sha256: createHash("sha256").update(inhalt).digest("hex"), besitzer: ANNA, bytes: inhalt };
    speicher.set(d.id, d);
    const { bytes: _b, originalname: _o, ...event } = d;
    const c = ctxUpload();
    await c.db!.tx(null, (cl) => c.events.senden(cl, "upload.hochgeladen", event));
  };
  const liste = async (): Promise<any[]> => {
    const r = await fetch(`${basis}/api/belege`, { headers: kopf("pruefer") });
    assert.equal(r.status, 200);
    return erste(await r.json());
  };
  const detail = async (id: string) => {
    const r = await fetch(`${basis}/api/belege/${id}`, { headers: kopf("pruefer") });
    assert.equal(r.status, 200);
    return einzeln(await r.json());
  };
  const fertigeNeue = async (vorher: Set<string>, anzahl: number): Promise<any[]> => {
    for (let i = 0; i < 300; i++) {
      await k.queue?.verteilen();
      const neu = (await liste()).filter((b) => !vorher.has(b.id));
      if (neu.length >= anzahl) {
        const ds = await Promise.all(neu.map((b) => detail(b.id)));
        if (ds.every((d) => d.status !== "neu" && d.status !== "braucht_bild")) return ds;
      }
      await warte(100);
    }
    assert.fail("Beleg wurde nicht verarbeitet");
  };
  async function verarbeite(inhalt: Buffer, name: string, typ: string, llm: string[] = [], verzoegerung = 0): Promise<any> {
    aufrufe = []; antworten = [...llm]; verzoegerungMs = verzoegerung; maxAktiv = 0;
    const vorher = new Set((await liste()).map((b) => b.id));
    await hoch(inhalt, name, typ);
    return (await fertigeNeue(vorher, 1))[0];
  }
  const csvText = async () => (await (await fetch(`${basis}/api/belege/export.csv?von=2000-01-01&bis=2100-12-31`, { headers: kopf("export") })).text());

  for (const [name, typ, bild] of [["foto.png", "image/png", pngBild], ["foto.jpg", "image/jpeg", jpgBild]] as const) {
    test(`${name}: Fake-Ollama bekommt images (base64) und bildModell, Felder, quelle bild, erkannt`, async () => {
      const bytes = await bild();
      const nr = "BD-" + name.slice(-3).toUpperCase() + "-1";
      const b = await verarbeite(bytes, name, typ, [JSON.stringify(beleg({ rechnungsnummer: nr, lieferant: "Bild Lieferant KG" }))]);
      assert.equal(b.status, "erkannt");
      assert.equal(b.quelle, "bild");
      assert.equal(b.rechnungsnummer, nr);
      assert.equal(b.lieferant, "Bild Lieferant KG");
      assert.deepEqual([b.netto_cent, b.ust_cent, b.brutto_cent], [10000, 2000, 12000]);
      assert.equal(aufrufe.length, 1);
      const a = aufrufe[0].body;
      assert.equal(a.model, "bild-modell");
      assert.deepEqual(a.messages[0].images, [bytes.toString("base64")]);
      assert.ok(a.format.properties?.netto_cent && a.format.properties?.brutto_cent, "Beleg-Schema als format");
    });
  }

  test("Bild mit falscher Summe → pruefen, quelle bild", async () => {
    const b = await verarbeite(await pngBild(), "fs.png", "image/png", [JSON.stringify(beleg({ rechnungsnummer: "BD-FS", brutto_cent: 12100 }))]);
    assert.equal(b.status, "pruefen");
    assert.equal(b.quelle, "bild");
  });

  test("Fake-Ollama hängt länger als bildTimeoutMs → pruefen, Grund llm_timeout", async () => {
    const b = await verarbeite(await pngBild(), "to.png", "image/png", [JSON.stringify(beleg({ rechnungsnummer: "BD-TO" }))], 2000);
    assert.equal(b.status, "pruefen");
    assert.equal(b.grund, "llm_timeout");
    assert.equal(aufrufe.length, 1, "keine Wiederholung nach Timeout");
  });

  test("zweimal ungültiges JSON → pruefen, Grund llm_antwort_ungueltig", async () => {
    const b = await verarbeite(await pngBild(), "kj.png", "image/png", ["kein json", "{nope"]);
    assert.equal(b.status, "pruefen");
    assert.equal(b.grund, "llm_antwort_ungueltig");
  });

  test("Scan-PDF → pruefen, Grund scan_pdf, kein Ollama-Aufruf", async () => {
    const b = await verarbeite(await scanPdf(), "scan.pdf", "application/pdf");
    assert.equal(b.status, "pruefen");
    assert.equal(b.grund, "scan_pdf");
    assert.equal(aufrufe.length, 0);
  });

  test("erkannter Bild-Beleg fehlt im CSV-Export, nach Bestätigung ist er drin", async () => {
    const b = await verarbeite(await pngBild(), "csv.png", "image/png", [JSON.stringify(beleg({ rechnungsnummer: "BD-CSV-1" }))]);
    assert.deepEqual([b.status, b.quelle], ["erkannt", "bild"]);
    assert.ok(!(await csvText()).includes("BD-CSV-1"), "unbestätigter Bild-Beleg darf nicht exportiert werden");
    const p = await fetch(`${basis}/api/belege/${b.id}`, { method: "PUT", headers: { "content-type": "application/json", ...kopf("pruefer") }, body: JSON.stringify(beleg({ rechnungsnummer: "BD-CSV-1" })) });
    assert.equal(p.status, 200);
    assert.ok((await csvText()).includes("BD-CSV-1"), "bestätigter Bild-Beleg im Export");
  });

  test("zwei Bilder gleichzeitig → Fake-Ollama sieht nie mehr als 1 gleichzeitige Anfrage", async () => {
    aufrufe = []; maxAktiv = 0; verzoegerungMs = 150;
    antworten = [JSON.stringify(beleg({ rechnungsnummer: "BD-P1" })), JSON.stringify(beleg({ rechnungsnummer: "BD-P2" }))];
    const vorher = new Set((await liste()).map((b) => b.id));
    await Promise.all([hoch(await pngBild(), "p1.png", "image/png"), hoch(await jpgBild(), "p2.jpg", "image/jpeg")]);
    const ds = await fertigeNeue(vorher, 2);
    assert.equal(ds.length, 2);
    assert.ok(ds.every((d) => d.status === "erkannt" && d.quelle === "bild"));
    assert.equal(aufrufe.length, 2);
    assert.equal(maxAktiv, 1);
  });
});

describe("belege Bildmodell Smoke (echtes Ollama)", { skip: !process.env.OLLAMA_URL && "OLLAMA_URL fehlt" }, () => {
  test("echter Aufruf mit generiertem Belegbild liefert Beleg-Felder", async () => {
    const { llmStructured } = await import("@mylib/kernel");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="white"/><g font-family="sans-serif" font-size="24" fill="black"><text x="20" y="40">Rechnung Nr. SM-2025-1</text><text x="20" y="80">Muster Lieferant GmbH, UID ATU12345678</text><text x="20" y="120">Datum: 2025-03-15</text><text x="20" y="180">Netto 100,00 EUR</text><text x="20" y="210">USt 20% 20,00 EUR</text><text x="20" y="240">Brutto 120,00 EUR</text></g></svg>`;
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    const schema = z.object({ rechnungsnummer: z.string(), brutto_cent: z.number().int() }).passthrough();
    const r = await llmStructured({ model: process.env.OLLAMA_BILD_MODELL ?? "qwen2.5vl:7b", schema, prompt: "Lies die Rechnung: rechnungsnummer und brutto_cent (Cent, ganze Zahl).", images: [png.toString("base64")], url: process.env.OLLAMA_URL, timeoutMs: 300000 });
    assert.equal(typeof r.rechnungsnummer, "string");
    assert.ok(Number.isInteger(r.brutto_cent));
  });
});
