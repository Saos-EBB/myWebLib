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

/*
 * Akzeptanztests A5 (Belege Stufe 1+2), Black-Box über HTTP, Fake-Ollama und DB-Abfragen.
 * Alle Test-PDFs und Bilder entstehen zur Laufzeit mit pdfkit/sharp (keine fremden Dateien, keine Lizenzfragen).
 * Annahmen zur Schnittstelle: DB-Schema `belege`, Tabelle `beleg`; JSON-Felder der API = Spaltennamen
 * (status, quelle, lieferant, rechnungsnummer, datum, netto_cent, ust_cent, brutto_cent, waehrung, uid, id);
 * Liste/Detail dürfen als Array/Objekt oder in einem Objekt mit einem Array/Objekt als einzigem Eigenschaftswert kommen.
 */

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

function ciiXml(o: { nummer: string; datum: string; lieferant: string; uid: string; netto: string; ust: string; brutto: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:en16931</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument><ram:ID>${o.nummer}</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">${o.datum}</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty><ram:Name>${o.lieferant}</ram:Name><ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${o.uid}</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>Käufer GmbH</ram:Name></ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:ApplicableTradeTax><ram:CalculatedAmount>${o.ust}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>${o.netto}</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>20.00</ram:RateApplicablePercent></ram:ApplicableTradeTax>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${o.netto}</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>${o.netto}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">${o.ust}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${o.brutto}</ram:GrandTotalAmount>
        <ram:DuePayableAmount>${o.brutto}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}

const zugferdPdf = (xml: string, anhang = "factur-x.xml") =>
  pdfBauen((d) => { d.text("Rechnung (PDF-Sicht, Inhalt steht im XML)"); d.file(Buffer.from(xml, "utf8"), { name: anhang, type: "text/xml", description: "Factur-X" }); });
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

interface Aufruf { url: string; body: any }
let aufrufe: Aufruf[] = [];
let antworten: string[] = [];
let ollama: Server;
let ollamaUrl: string;

async function starteOllama() {
  ollama = createServer((req, res) => {
    const teile: Buffer[] = [];
    req.on("data", (c) => teile.push(c));
    req.on("end", () => {
      aufrufe.push({ url: req.url ?? "", body: JSON.parse(Buffer.concat(teile).toString("utf8")) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ message: { role: "assistant", content: antworten.shift() ?? "" }, done: true }));
    });
  });
  await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
const erste = (x: any): any => (Array.isArray(x) ? x : x && typeof x === "object" && !("id" in x) ? Object.values(x).find(Array.isArray) ?? x : x);
const einzeln = (x: any): any => (x && typeof x === "object" && !("id" in x) && Object.values(x).length === 1 ? Object.values(x)[0] : x);

describe("belege ohne DB", () => {
  test("Manifest gültig, braucht upload", () => {
    assert.deepEqual(pruefeManifest(belege), []);
    assert.ok(belege.braucht.includes("upload"));
  });
});

describe("belege gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;

  before(async () => {
    await starteOllama();
    t = await testDb(DB, ["upload", "belege"]);
    k = await ladeKernel({
      manifeste: [upload, belege],
      tenant: { module: {
        upload: {},
        belege: { formular: "belege", modell: "test-modell", ollamaUrl, csv: { spalten: ["rechnungsnummer", "lieferant", "datum", "brutto_cent"], trennzeichen: ";" } },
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
  const kopf = (wer: string | null): Record<string, string> => (wer ? { "x-test": wer } : {});
  const hoch = async (formular: string, inhalt: Buffer, name: string, typ: string) => {
    const d: FakeDatei = { id: randomUUID(), formular, originalname: name, typ, groesse: inhalt.length, sha256: createHash("sha256").update(inhalt).digest("hex"), besitzer: ANNA, bytes: inhalt };
    speicher.set(d.id, d);
    const { bytes: _b, originalname: _o, ...event } = d;
    const c = ctxUpload();
    await c.db!.tx(null, (cl) => c.events.senden(cl, "upload.hochgeladen", event));
  };
  const liste = async (query = ""): Promise<any[]> => {
    const r = await fetch(`${basis}/api/belege${query}`, { headers: kopf("pruefer") });
    assert.equal(r.status, 200);
    return erste(await r.json());
  };
  const detail = async (id: string) => {
    const r = await fetch(`${basis}/api/belege/${id}`, { headers: kopf("pruefer") });
    assert.equal(r.status, 200);
    return einzeln(await r.json());
  };

  /** Lädt hoch, wartet auf den neuen Beleg und darauf, dass der Job ihn aus `neu` herausholt. */
  async function verarbeite(inhalt: Buffer, name: string, typ: string, llm: string[] = []): Promise<any> {
    aufrufe = []; antworten = [...llm];
    const vorher = new Set((await liste()).map((b) => b.id));
    await hoch("belege", inhalt, name, typ);
    for (let i = 0; i < 200; i++) {
      await k.queue?.verteilen();
      const neu = (await liste()).find((b) => !vorher.has(b.id));
      if (neu) {
        const d = await detail(neu.id);
        if (d.status !== "neu") return d;
      }
      await warte(100);
    }
    assert.fail("Beleg wurde nicht verarbeitet");
  }
  const llmNutzte = (text: string) => aufrufe.some((a) => JSON.stringify(a.body.messages).includes(text));

  test("ZUGFeRD-PDF: Felder exakt aus dem XML, quelle xml, erkannt, Fake-Ollama nicht aufgerufen", async () => {
    const xml = ciiXml({ nummer: "ZF-2025-0042", datum: "20250315", lieferant: "Xml Lieferant GmbH", uid: "ATU12345678", netto: "100.00", ust: "20.00", brutto: "120.00" });
    const b = await verarbeite(await zugferdPdf(xml), "zf.pdf", "application/pdf");
    assert.equal(b.status, "erkannt");
    assert.equal(b.quelle, "xml");
    assert.deepEqual([b.netto_cent, b.ust_cent, b.brutto_cent], [10000, 2000, 12000]);
    assert.equal(b.rechnungsnummer, "ZF-2025-0042");
    assert.equal(String(b.datum).slice(0, 10), "2025-03-15");
    assert.equal(b.lieferant, "Xml Lieferant GmbH");
    assert.equal(b.uid, "ATU12345678");
    assert.equal(b.waehrung, "EUR");
    assert.equal(aufrufe.length, 0, "kein LLM-Aufruf in Stufe 1");
  });

  test("ZUGFeRD: alternative Anhangsnamen (xrechnung.xml) werden erkannt", async () => {
    const xml = ciiXml({ nummer: "XR-1", datum: "20250316", lieferant: "Xr GmbH", uid: "ATU12345678", netto: "50.50", ust: "10.10", brutto: "60.60" });
    const b = await verarbeite(await zugferdPdf(xml, "xrechnung.xml"), "xr.pdf", "application/pdf");
    assert.equal(b.quelle, "xml");
    assert.deepEqual([b.netto_cent, b.ust_cent, b.brutto_cent], [5050, 1010, 6060]);
    assert.equal(aufrufe.length, 0);
  });

  test("Text-PDF: Fake-Ollama bekommt format und PDF-Text im Prompt, Felder übernommen, quelle text", async () => {
    const pdf = await textPdf(["Rechnung Nr. TX-2025-7", "Lieferant: Text Lieferant OG", "Summe brutto: 120,00 EUR"]);
    const b = await verarbeite(pdf, "t.pdf", "application/pdf", [JSON.stringify(beleg({ lieferant: "Text Lieferant OG", rechnungsnummer: "TX-2025-7" }))]);
    assert.equal(b.status, "erkannt");
    assert.equal(b.quelle, "text");
    assert.equal(b.lieferant, "Text Lieferant OG");
    assert.equal(b.rechnungsnummer, "TX-2025-7");
    assert.deepEqual([b.netto_cent, b.ust_cent, b.brutto_cent], [10000, 2000, 12000]);
    assert.equal(aufrufe.length, 1);
    const a = aufrufe[0].body;
    assert.equal(a.model, "test-modell");
    assert.equal(typeof a.format, "object");
    assert.ok(a.format.properties?.netto_cent && a.format.properties?.brutto_cent, "JSON-Schema des Belegs als format");
    assert.ok(llmNutzte("TX-2025-7") && llmNutzte("Text Lieferant OG"), "PDF-Text steht im Prompt");
    assert.equal(a.messages[0].images, undefined);
  });

  test("Text-PDF, falsche Summe (netto+ust≠brutto) → pruefen", async () => {
    const pdf = await textPdf(["Rechnung Nr. FS-1", "Summe 121,00"]);
    const b = await verarbeite(pdf, "fs.pdf", "application/pdf", [JSON.stringify(beleg({ rechnungsnummer: "FS-1", brutto_cent: 12100 }))]);
    assert.equal(b.status, "pruefen");
    assert.equal(b.quelle, "text");
  });

  test("Datum in der Zukunft → pruefen", async () => {
    const pdf = await textPdf(["Rechnung Nr. ZK-1", "Summe 120,00"]);
    const b = await verarbeite(pdf, "zk.pdf", "application/pdf", [JSON.stringify(beleg({ rechnungsnummer: "ZK-1", datum: "2999-01-01" }))]);
    assert.equal(b.status, "pruefen");
  });

  test("falsche UID (AT123) → pruefen", async () => {
    const pdf = await textPdf(["Rechnung Nr. UD-1", "Summe 120,00"]);
    const b = await verarbeite(pdf, "ud.pdf", "application/pdf", [JSON.stringify(beleg({ rechnungsnummer: "UD-1", uid: "AT123" }))]);
    assert.equal(b.status, "pruefen");
  });

  test("LLM liefert zweimal ungültiges JSON → pruefen", async () => {
    const pdf = await textPdf(["Rechnung Nr. KJ-1", "Summe 120,00"]);
    const b = await verarbeite(pdf, "kj.pdf", "application/pdf", ["das ist kein json", "{nope"]);
    assert.equal(b.status, "pruefen");
    assert.ok(aufrufe.length >= 2);
  });

  test("Scan-PDF (ohne Text) → braucht_bild, kein LLM-Aufruf", async () => {
    const b = await verarbeite(await scanPdf(), "scan.pdf", "application/pdf");
    assert.equal(b.status, "braucht_bild");
    assert.equal(aufrufe.length, 0);
  });

  test("PNG-Beleg → braucht_bild, kein LLM-Aufruf", async () => {
    const b = await verarbeite(await pngBild(), "foto.png", "image/png");
    assert.equal(b.status, "braucht_bild");
    assert.equal(aufrufe.length, 0);
  });

  test("Upload in ein anderes Formular → kein Beleg", async () => {
    const vorher = (await liste()).length;
    await hoch("sonstiges", await pngBild(), "x.png", "image/png");
    for (let i = 0; i < 5; i++) { await k.queue?.verteilen(); await warte(200); }
    assert.equal((await liste()).length, vorher);
    assert.equal((await admin("SELECT count(*)::int AS n FROM belege.beleg", DB)).rows[0].n, vorher);
  });

  test("Beträge sind ganze Zahlen (Spaltentyp und JSON-Typ)", async () => {
    const spalten = await admin("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'belege' AND table_name = 'beleg' AND column_name IN ('netto_cent','ust_cent','brutto_cent')", DB);
    assert.equal(spalten.rows.length, 3);
    for (const s of spalten.rows) assert.ok(["integer", "bigint"].includes(s.data_type), `${s.column_name}: ${s.data_type}`);
    const b = (await liste("?status=erkannt"))[0];
    assert.ok(b, "mindestens ein erkannter Beleg");
    for (const f of ["netto_cent", "ust_cent", "brutto_cent"]) assert.ok(Number.isInteger(b[f]), `${f} ist Ganzzahl (${typeof b[f]})`);
  });

  test("Liste: Filter status; Routen verlangen belege.pruefen (401 ohne Login, 403 ohne Recht)", async () => {
    const pruefen = await liste("?status=pruefen");
    assert.ok(pruefen.length >= 4);
    assert.ok(pruefen.every((b) => b.status === "pruefen"));
    assert.equal((await fetch(`${basis}/api/belege`)).status, 401);
    assert.equal((await fetch(`${basis}/api/belege`, { headers: kopf("anna") })).status, 403);
    assert.equal((await fetch(`${basis}/api/belege/${pruefen[0].id}`, { headers: kopf("anna") })).status, 403);
  });

  describe("Korrektur und Bestätigung", () => {
    const put = (wer: string | null, id: string, body: unknown) =>
      fetch(`${basis}/api/belege/${id}`, { method: "PUT", headers: { "content-type": "application/json", ...kopf(wer) }, body: JSON.stringify(body) });
    const korrektur = (o: Partial<Record<string, unknown>> = {}) => beleg({ lieferant: "Korrigiert KG", rechnungsnummer: "KO-1", ...o });

    test("PUT korrigiert und bestätigt → bestaetigt, Felder übernommen", async () => {
      const b = (await liste("?status=pruefen"))[0];
      const r = await put("pruefer", b.id, korrektur());
      assert.equal(r.status, 200);
      const d = await detail(b.id);
      assert.equal(d.status, "bestaetigt");
      assert.equal(d.lieferant, "Korrigiert KG");
      assert.equal(d.brutto_cent, 12000);
    });

    test("PUT mit Plausi-Fehler (netto+ust≠brutto) → 400, Beleg bleibt unverändert (Plausi erneut = Ablehnung)", async () => {
      const b = (await liste("?status=pruefen"))[0];
      const vorher = await detail(b.id);
      assert.equal((await put("pruefer", b.id, korrektur({ brutto_cent: 99999 }))).status, 400);
      const nachher = await detail(b.id);
      assert.equal(nachher.status, "pruefen");
      assert.equal(nachher.brutto_cent, vorher.brutto_cent);
    });

    test("PUT ohne Recht → 403, ohne Login → 401, unbekannte id → 404, ungültige Felder → 400", async () => {
      const b = (await liste("?status=pruefen"))[0];
      assert.equal((await put("anna", b.id, korrektur())).status, 403);
      assert.equal((await put(null, b.id, korrektur())).status, 401);
      assert.equal((await put("pruefer", "00000000-0000-4000-8000-000000000000", korrektur())).status, 404);
      assert.equal((await put("pruefer", b.id, korrektur({ netto_cent: 100.5 }))).status, 400);
      assert.equal((await detail(b.id)).status, "pruefen");
    });
  });

  describe("CSV-Export", () => {
    const csv = (wer: string | null, query = "?von=2000-01-01&bis=2100-12-31") => fetch(`${basis}/api/belege/export.csv${query}`, { headers: kopf(wer) });

    test("Recht belege.exportieren nötig (401/403)", async () => {
      assert.equal((await csv(null)).status, 401);
      assert.equal((await csv("anna")).status, 403);
      assert.equal((await csv("pruefer")).status, 403);
    });

    const zeilenDes = async () => (await (await csv("export")).text()).split(/\r?\n/).filter(Boolean);

    test("nur bestaetigt, und erkannt nur bei quelle xml; Text-Beleg erst nach Bestätigung; Spaltenreihenfolge; Formelzellen entschärft", async () => {
      const pdf = await textPdf(["Rechnung Nr. CS-1", "Summe 120,00"]);
      const textBeleg = await verarbeite(pdf, "cs.pdf", "application/pdf", [JSON.stringify(beleg({ rechnungsnummer: "CS-1", lieferant: "=SUMME(A1)" }))]);
      assert.deepEqual([textBeleg.status, textBeleg.quelle], ["erkannt", "text"]);

      const r = await csv("export");
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type") ?? "", /csv/);
      const vorher = (await r.text()).split(/\r?\n/).filter(Boolean);
      assert.deepEqual(vorher[0].replaceAll('"', "").split(";"), ["rechnungsnummer", "lieferant", "datum", "brutto_cent"]);
      const text = vorher.join("\n");
      for (const drin of ["ZF-2025-0042", "KO-1"]) assert.ok(text.includes(drin), `${drin} (erkannt/xml bzw. bestaetigt) fehlt`);
      for (const draussen of ["TX-2025-7", "CS-1", "FS-1", "ZK-1", "UD-1"]) assert.ok(!text.includes(draussen), `${draussen} (Text-Beleg unbestätigt bzw. pruefen) darf nicht exportiert werden`);

      const p = await fetch(`${basis}/api/belege/${textBeleg.id}`, { method: "PUT", headers: { "content-type": "application/json", ...kopf("pruefer") }, body: JSON.stringify(beleg({ rechnungsnummer: "CS-1", lieferant: "=SUMME(A1)" })) });
      assert.equal(p.status, 200);
      const nachher = await zeilenDes();
      const cs = nachher.find((z) => z.includes("CS-1"))!;
      assert.ok(cs, "bestätigter Text-Beleg erscheint im Export");
      assert.ok(cs.startsWith("CS-1") || cs.startsWith('"CS-1"'), "erste Spalte = rechnungsnummer");
      assert.ok(cs.replaceAll('"', "").includes("'=SUMME(A1)"), "Formelzelle mit Apostroph entschärft");
      for (const z of nachher) for (const zelle of z.replaceAll('"', "").split(";")) assert.ok(!/^[=+\-@]/.test(zelle), `Zelle beginnt mit Formelzeichen: ${zelle}`);
    });
  });
});
