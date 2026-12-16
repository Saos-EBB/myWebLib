import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import PDFDocument from "pdfkit";
import wissen from "./index";

/*
 * Akzeptanztests A6 (Frage-Antwort), Black-Box über HTTP, Fake-Ollama und DB-Abfragen.
 * Test-PDFs entstehen zur Laufzeit mit pdfkit; die Embeddings des Fake-Ollama sind deterministisch aus Schlüsselwörtern
 * abgeleitet (keine echten Modelle, keine erfundenen Messwerte).
 * Annahmen: DB-Schema `wissen` (Tabellen dokument[id,titel,besitzer,freigabe,quelle,upload_id,status], chunk[id,dokument_id,nr,text,embedding]);
 * Antwort von POST /dokumente und GET /dokumente enthält `id` (Objekt/Array ggf. in einem Wrapper-Objekt);
 * die Chunk-ID im LLM-Schema ist derselbe Wert wie wissen.chunk.id (so wie er per JSON aus der DB kommt).
 */

const DB = "wissen_test";
const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
const BERT = "4c8f5c1e-1111-4222-8333-444455556666";
const CHEF = "5c8f5c1e-1111-4222-8333-444455556666";
const NIX = "6c8f5c1e-1111-4222-8333-444455556666";
const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  anna: { id: ANNA, rechte: new Set(["wissen.hochladen", "wissen.fragen"]) },
  bert: { id: BERT, rechte: new Set(["wissen.hochladen", "wissen.fragen"]) },
  chef: { id: CHEF, rechte: new Set(["wissen.fragen", "wissen.alle"]) },
  nix: { id: NIX, rechte: new Set() },
};
const NICHTS = "Dazu finde ich nichts in deinen Dokumenten.";

// ---- Fake-Modul upload -----------------------------------------------------------------------------------------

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

function textPdf(zeilen: string[]): Promise<Buffer> {
  return new Promise((ok, fehler) => {
    const d = new PDFDocument({ compress: false });
    const teile: Buffer[] = [];
    d.on("data", (c: Buffer) => teile.push(c));
    d.on("end", () => ok(Buffer.concat(teile)));
    d.on("error", fehler);
    for (const z of zeilen) d.text(z);
    d.end();
  });
}

// ---- Fake-Ollama -----------------------------------------------------------------------------------------------

/** Schlüsselwort → feste Dimension. Texte ohne Schlüsselwort bekommen eine Dimension aus dem Hash des Textes (unähnlich zu allem anderen). */
const SCHLUESSEL = ["huber", "orion", "urlaub", "garantie", "kantine", "drucker"];
function vektor(text: string): number[] {
  const v = new Array<number>(1024).fill(0);
  const worte = text.toLowerCase().split(/[^a-zäöüß0-9]+/);
  let treffer = 0;
  for (const w of worte) { const i = SCHLUESSEL.indexOf(w); if (i >= 0) { v[i] = 1; treffer++; } }
  if (!treffer) v[100 + (createHash("sha256").update(text).digest().readUInt16BE(0) % 900)] = 1;
  return v;
}

interface Aufruf { url: string; body: any }
let aufrufe: Aufruf[] = [];
/** Steuerbar: bekommt den Chat-Request, liefert den JSON-Inhalt der Antwort. */
let chat: (body: any) => unknown = () => ({ antwort: "", quellen: [] });
let ollama: Server;
let ollamaUrl: string;

async function starteOllama() {
  ollama = createServer((req, res) => {
    const teile: Buffer[] = [];
    req.on("data", (c) => teile.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(teile).toString("utf8"));
      aufrufe.push({ url: req.url ?? "", body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/embed") {
        const eingabe: string[] = Array.isArray(body.input) ? body.input : [body.input];
        res.end(JSON.stringify({ model: body.model, embeddings: eingabe.map(vektor) }));
      } else {
        res.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify(chat(body)) }, done: true }));
      }
    });
  });
  await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
const einzeln = (x: any): any => (x && typeof x === "object" && !Array.isArray(x) && !("id" in x) && Object.values(x).length === 1 ? Object.values(x)[0] : x);
const alsListe = (x: any): any[] => (Array.isArray(x) ? x : (Object.values(x).find(Array.isArray) as any[]) ?? []);
const chatAufrufe = () => aufrufe.filter((a) => a.url === "/api/chat");
const prompt = (a: Aufruf) => JSON.stringify(a.body.messages);

describe("wissen ohne DB", () => {
  test("Manifest gültig, braucht upload", () => {
    assert.deepEqual(pruefeManifest(wissen), []);
    assert.ok(wissen.braucht.includes("upload"));
  });

  test("Manifest: live, Seiten und Navigation mit Recht wissen.fragen", () => {
    assert.equal(wissen.status, "live");
    assert.equal(wissen.ui.seiten, "./ui/seiten");
    assert.deepEqual(wissen.ui.navigation, [{ label: "Wissen", pfad: "/wissen", recht: "wissen.fragen" }]);
  });
});

describe("wissen gegen Postgres (pgvector)", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;

  before(async () => {
    await starteOllama();
    t = await testDb(DB, ["upload", "wissen"]);
    k = await ladeKernel({
      manifeste: [upload, wissen],
      tenant: { module: {
        upload: {},
        wissen: { formular: "wissen", embedModell: "test-embed", ollamaUrl, chunkZeichen: 800, ueberlappung: 100, maxTextBytes: 5000 },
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

  const kopf = (wer: string | null): Record<string, string> => (wer ? { "x-test": wer } : {});
  const sql = async (q: string, p: unknown[] = []) => {
    const { Client } = await import("pg");
    const u = new URL(process.env.KERNEL_TEST_PG!); u.pathname = `/${DB}`;
    const c = new Client({ connectionString: u.toString() });
    await c.connect();
    try { return (await c.query(q, p)).rows; } finally { await c.end(); }
  };
  const postText = (wer: string | null, titel: string, body: string | Buffer, query = "", typ = "text/plain; charset=utf-8") =>
    fetch(`${basis}/api/wissen/dokumente?titel=${encodeURIComponent(titel)}${query}`, { method: "POST", headers: { "content-type": typ, ...kopf(wer) }, body: typeof body === "string" ? body : new Uint8Array(body) });
  const dokId = async (titel: string): Promise<string> => (await sql("SELECT id FROM wissen.dokument WHERE titel = $1", [titel]))[0]?.id;
  const warteFertig = async (titel: string, ziel = "fertig"): Promise<any> => {
    for (let i = 0; i < 200; i++) {
      await k.queue?.verteilen();
      const z = (await sql("SELECT * FROM wissen.dokument WHERE titel = $1", [titel]))[0];
      if (z && z.status === ziel) return z;
      if (z && z.status === "fehler" && ziel !== "fehler") assert.fail(`Dokument ${titel} im Status fehler`);
      await warte(100);
    }
    assert.fail(`Dokument ${titel} nicht ${ziel}`);
  };
  /** Legt ein Textdokument an und wartet, bis es fertig ist. */
  const textDok = async (wer: string, titel: string, text: string, query = "") => {
    const r = await postText(wer, titel, text, query);
    assert.ok([200, 201, 202].includes(r.status), `POST ${titel}: ${r.status}`);
    await warteFertig(titel);
    return dokId(titel);
  };
  const frage = (wer: string | null, text: string) =>
    fetch(`${basis}/api/wissen/frage`, { method: "POST", headers: { "content-type": "application/json", ...kopf(wer) }, body: JSON.stringify({ frage: text }) });
  const stelle = async (wer: string, text: string, llm?: (body: any) => unknown) => {
    aufrufe = [];
    if (llm) chat = llm;
    else {
      // Standard-LLM: nennt jeden Chunk als Quelle, dessen Text im Prompt steht (Chunks vorab laden)
      const alle = await sql("SELECT id, text FROM wissen.chunk");
      chat = (body) => {
        const p = JSON.stringify(body.messages);
        return { antwort: "Antwort aus den Dokumenten.", quellen: alle.filter((c) => p.includes(JSON.stringify(c.text).slice(1, -1))).map((c) => c.id) };
      };
    }
    const r = await frage(wer, text);
    return { r, j: r.status === 200 ? await r.json() : null };
  };

  describe("Einstellungen für die UI", () => {
    test("liefert formular und maxTextBytes, nur mit Recht wissen.hochladen", async () => {
      const r = await fetch(`${basis}/api/wissen/einstellungen`, { headers: kopf("anna") });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { formular: "wissen", maxTextBytes: 5000 });
      assert.equal((await fetch(`${basis}/api/wissen/einstellungen`)).status, 401);
      assert.equal((await fetch(`${basis}/api/wissen/einstellungen`, { headers: kopf("chef") })).status, 403);
    });
  });

  describe("Ingest Text", () => {
    test("text/plain → Job → Dokument fertig, Chunks mit Embedding (1024)", async () => {
      aufrufe = [];
      const r = await postText("anna", "kurz", "Die Garantie beträgt zwei Jahre ab Kaufdatum.");
      assert.ok([200, 201, 202].includes(r.status), String(r.status));
      const d = await warteFertig("kurz");
      assert.equal(d.besitzer, ANNA);
      assert.equal(d.freigabe, false);
      assert.equal(d.quelle, "text");
      const chunks = await sql("SELECT nr, text, vector_dims(embedding) AS dim FROM wissen.chunk WHERE dokument_id = $1 ORDER BY nr", [d.id]);
      assert.equal(chunks.length, 1);
      assert.equal(chunks[0].dim, 1024);
      assert.ok(chunks[0].text.includes("Garantie"));
      const emb = aufrufe.find((a) => a.url === "/api/embed");
      assert.ok(emb, "Embedding-API aufgerufen");
      assert.equal(emb!.body.model, "test-embed");
    });

    test("text/markdown wird akzeptiert", async () => {
      const r = await postText("anna", "md", "# Titel\n\nDrucker im Büro.", "", "text/markdown");
      assert.ok([200, 201, 202].includes(r.status), String(r.status));
      await warteFertig("md");
    });

    test("langer Text → mehrere Chunks (~800 Zeichen) mit Überlappung, Reihenfolge nr", async () => {
      const absaetze = Array.from({ length: 12 }, (_, i) => `Absatz ${i + 1}: ` + `Satz${i} mit etwas Füllstoff für die Kantine und andere Dinge. `.repeat(5).trim()).join("\n\n");
      const id = await textDok("anna", "lang", absaetze);
      const chunks = await sql("SELECT nr, text FROM wissen.chunk WHERE dokument_id = $1 ORDER BY nr", [id]);
      assert.ok(chunks.length >= 3, `Chunks: ${chunks.length}`);
      assert.deepEqual(chunks.map((c) => c.nr), chunks.map((_, i) => chunks[0].nr + i));
      for (const c of chunks) assert.ok(c.text.length <= 1000 && c.text.length > 0, `Chunklänge ${c.text.length}`);
      for (let i = 1; i < chunks.length; i++) {
        const anfang = chunks[i].text.trim().slice(0, 15);
        assert.ok(chunks[i - 1].text.includes(anfang), `Chunk ${i} beginnt mit Überlappung aus Chunk ${i - 1}`);
      }
    });

    test("kein gültiges UTF-8 → 400, zu groß → 413, ohne Recht → 403, ohne Login → 401", async () => {
      assert.equal((await postText("anna", "kaputt", Buffer.from([0xff, 0xfe, 0xfd, 0x80]))).status, 400);
      assert.equal((await postText("anna", "riesig", "x".repeat(6000))).status, 413);
      assert.equal((await postText("chef", "ohnerecht", "text")).status, 403);
      assert.equal((await postText("nix", "ohnerecht", "text")).status, 403);
      assert.equal((await postText(null, "anonym", "text")).status, 401);
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.dokument WHERE titel IN ('kaputt','riesig','ohnerecht','anonym')"))[0].n, 0);
    });
  });

  describe("Ingest PDF über upload.hochgeladen", () => {
    const hoch = async (formular: string, inhalt: Buffer) => {
      const d: FakeDatei = { id: randomUUID(), formular, originalname: "x.pdf", typ: "application/pdf", groesse: inhalt.length, sha256: createHash("sha256").update(inhalt).digest("hex"), besitzer: ANNA, bytes: inhalt };
      speicher.set(d.id, d);
      const { bytes: _b, originalname: _o, ...event } = d;
      const c = k.module.find((m) => m.manifest.name === "upload")!.kontext as ModulKontext<any>;
      await c.db!.tx(null, (cl) => c.events.senden(cl, "upload.hochgeladen", event));
      return d.id;
    };

    test("PDF im passenden Formular → Dokument fertig, Besitzer = Upload-Besitzer, nicht freigegeben, Chunks", async () => {
      const uid = await hoch("wissen", await textPdf(["Handbuch Kantine", "Die Kantine öffnet um acht Uhr."]));
      for (let i = 0; i < 200; i++) {
        await k.queue?.verteilen();
        const z = (await sql("SELECT * FROM wissen.dokument WHERE upload_id = $1", [uid]))[0];
        if (z?.status === "fertig") {
          assert.equal(z.quelle, "upload");
          assert.equal(z.besitzer, ANNA);
          assert.equal(z.freigabe, false);
          const n = (await sql("SELECT count(*)::int AS n FROM wissen.chunk WHERE dokument_id = $1 AND embedding IS NOT NULL", [z.id]))[0].n;
          assert.ok(n >= 1);
          return;
        }
        await warte(100);
      }
      assert.fail("PDF nicht verarbeitet");
    });

    test("anderes Formular → nichts", async () => {
      const vorher = (await sql("SELECT count(*)::int AS n FROM wissen.dokument"))[0].n;
      const uid = await hoch("sonstiges", await textPdf(["Irgendwas"]));
      for (let i = 0; i < 5; i++) { await k.queue?.verteilen(); await warte(200); }
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.dokument"))[0].n, vorher);
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.dokument WHERE upload_id = $1", [uid]))[0].n, 0);
    });
  });

  describe("Rechte bei der Frage", () => {
    test("Frage ohne Login 401, ohne wissen.fragen 403, ungültiger Body 400", async () => {
      assert.equal((await frage(null, "Was?")).status, 401);
      assert.equal((await frage("nix", "Was?")).status, 403);
      const r = await fetch(`${basis}/api/wissen/frage`, { method: "POST", headers: { "content-type": "application/json", ...kopf("anna") }, body: JSON.stringify({ nope: 1 }) });
      assert.equal(r.status, 400);
    });

    test("fremdes privates Dokument: Chunk kommt nie ins LLM-Prompt, Antwort ohne diese Quelle", async () => {
      const geheim = "Projekt Orion startet im Mai mit Budget GEHEIM-4711.";
      const a = await textDok("anna", "orion-privat", geheim);
      const eigen = await textDok("bert", "orion-bert", "Orion Kontaktliste von Bert: Pforte erreichbar.");
      // Bert fragt: sein eigenes Dokument passt, Annas privates darf nie auftauchen.
      const { r, j } = await stelle("bert", "Was ist Orion?");
      assert.equal(r.status, 200);
      const calls = chatAufrufe();
      assert.ok(calls.length >= 1, "eigenes Dokument führt zum LLM-Aufruf");
      for (const c of calls) assert.ok(!prompt(c).includes("GEHEIM-4711"), "privater Text im Prompt");
      assert.ok(!JSON.stringify(j).includes("GEHEIM-4711"));
      assert.ok(!j.quellen.some((q: any) => q.dokumentId === a), "fremde Quelle in der Antwort");
      assert.ok(j.quellen.some((q: any) => q.dokumentId === eigen));
    });

    test("nur fremdes privates Dokument passt → feste Antwort, kein LLM-Aufruf", async () => {
      await textDok("anna", "garantie-privat", "Die Garantie für GEHEIM-0815 gilt fünf Jahre.");
      const { j } = await stelle("bert", "Wie lange gilt die Garantie?");
      assert.equal(j.antwort, NICHTS);
      assert.deepEqual(j.quellen, []);
      assert.equal(chatAufrufe().length, 0);
      for (const a of aufrufe) assert.ok(!JSON.stringify(a.body).includes("GEHEIM-0815"));
    });

    test("freigabe=true macht das Dokument für andere sichtbar", async () => {
      const id = await textDok("anna", "urlaub-frei", "Urlaub wird vier Wochen vorher beantragt.", "&freigabe=true");
      assert.equal((await sql("SELECT freigabe FROM wissen.dokument WHERE id = $1", [id]))[0].freigabe, true);
      const { j } = await stelle("bert", "Wie beantrage ich Urlaub?");
      assert.ok(chatAufrufe().length >= 1);
      assert.ok(chatAufrufe().some((c) => prompt(c).includes("vier Wochen")));
      assert.ok(j.quellen.some((q: any) => q.dokumentId === id));
    });

    test("Recht wissen.alle sieht auch private Dokumente", async () => {
      const id = await textDok("anna", "drucker-privat", "Der Drucker im Keller braucht Toner GEHEIM-9999.");
      const { j } = await stelle("chef", "Wo steht der Drucker?");
      assert.ok(chatAufrufe().some((c) => prompt(c).includes("GEHEIM-9999")));
      assert.ok(j.quellen.some((q: any) => q.dokumentId === id));
    });

    test("GET /dokumente zeigt nur sichtbare Dokumente", async () => {
      const r = await fetch(`${basis}/api/wissen/dokumente`, { headers: kopf("bert") });
      assert.equal(r.status, 200);
      const titel = alsListe(await r.json()).map((d) => d.titel);
      assert.ok(titel.includes("urlaub-frei") && titel.includes("orion-bert"));
      assert.ok(!titel.includes("orion-privat") && !titel.includes("drucker-privat"));
      assert.equal((await fetch(`${basis}/api/wissen/dokumente`)).status, 401);
    });
  });

  describe("Antwort und Quellen", () => {
    test("Quelle hat dokumentId, titel, chunkNr, auszug; erfundene Chunk-IDs werden verworfen", async () => {
      const id = await textDok("anna", "huber-rechnung", "Lieferant Huber GmbH liefert Schrauben und Muttern.", "&freigabe=true");
      const echt = (await sql("SELECT id FROM wissen.chunk WHERE dokument_id = $1", [id]))[0].id;
      const erfunden = typeof echt === "number" ? 987654321 : /^\d+$/.test(String(echt)) ? "987654321" : randomUUID();
      const { r, j } = await stelle("bert", "Lieferant Huber", () => ({ antwort: "Huber liefert Schrauben.", quellen: [echt, erfunden] }));
      assert.equal(r.status, 200);
      assert.equal(chatAufrufe().length, 1);
      assert.equal(j.antwort, "Huber liefert Schrauben.");
      assert.equal(j.quellen.length, 1, "erfundene Quelle verworfen");
      assert.equal(j.quellen[0].dokumentId, id);
      assert.equal(j.quellen[0].titel, "huber-rechnung");
      assert.equal(typeof j.quellen[0].chunkNr, "number");
      assert.ok(j.quellen[0].auszug.includes("Huber"));
    });

    test("LLM nennt nur erfundene Quellen → Antwort ohne Quellen", async () => {
      const { j } = await stelle("bert", "Lieferant Huber", () => ({ antwort: "Irgendwas.", quellen: [123456789, "gibt-es-nicht"] }));
      assert.deepEqual(j.quellen, []);
    });

    test("Prompt enthält die Treffer und das Modell chatModell (Standard qwen2.5vl:7b) mit JSON-Schema-format", async () => {
      await stelle("bert", "Lieferant Huber");
      const c = chatAufrufe()[0];
      assert.equal(c.body.model, "qwen2.5vl:7b");
      assert.equal(typeof c.body.format, "object");
      assert.ok(prompt(c).includes("Schrauben und Muttern"));
    });

    test("nichts gefunden → feste Antwort, quellen [], kein /api/chat-Aufruf", async () => {
      const { r, j } = await stelle("bert", "Wie wird das Wetter auf dem Mars?");
      assert.equal(r.status, 200);
      assert.equal(j.antwort, NICHTS);
      assert.deepEqual(j.quellen, []);
      assert.equal(chatAufrufe().length, 0);
    });

    test("Volltext findet exakte Rechnungsnummer RE-2025-0042 trotz unähnlichem Embedding", async () => {
      const id = await textDok("anna", "eingang", "Eingangsrechnung RE-2025-0042 vom 3. März, zahlbar in 14 Tagen.", "&freigabe=true");
      const vq = vektor("RE-2025-0042"), vc = vektor("Eingangsrechnung RE-2025-0042 vom 3. März, zahlbar in 14 Tagen.");
      assert.equal(vq.reduce((s, x, i) => s + x * vc[i], 0), 0, "Test-Voraussetzung: Embeddings orthogonal");
      const { r, j } = await stelle("bert", "RE-2025-0042");
      assert.equal(r.status, 200);
      assert.equal(chatAufrufe().length, 1);
      assert.ok(prompt(chatAufrufe()[0]).includes("RE-2025-0042"));
      assert.ok(j.quellen.some((q: any) => q.dokumentId === id));
    });
  });

  describe("Löschen", () => {
    const del = (wer: string | null, id: string) => fetch(`${basis}/api/wissen/dokumente/${id}`, { method: "DELETE", headers: kopf(wer) });

    test("Fremder (ohne wissen.alle) 403/404, Dokument bleibt; ohne Login 401", async () => {
      const id = await textDok("anna", "loesch-1", "Kantine schließt freitags früh.");
      assert.equal((await del(null, id)).status, 401);
      assert.ok([403, 404].includes((await del("bert", id)).status));
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.dokument WHERE id = $1", [id]))[0].n, 1);
      assert.ok((await sql("SELECT count(*)::int AS n FROM wissen.chunk WHERE dokument_id = $1", [id]))[0].n >= 1);
    });

    test("Besitzer löscht → Dokument und Chunks weg, danach nicht mehr findbar", async () => {
      const id = await textDok("anna", "loesch-2", "Kantine hat einen neuen Wochenplan.");
      const r = await del("anna", id);
      assert.ok([200, 204].includes(r.status), String(r.status));
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.dokument WHERE id = $1", [id]))[0].n, 0);
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.chunk WHERE dokument_id = $1", [id]))[0].n, 0);
      assert.equal((await del("anna", id)).status, 404);
    });

    test("wissen.alle darf fremdes Dokument löschen", async () => {
      const id = await textDok("anna", "loesch-3", "Kantine Sonderöffnung.");
      assert.ok([200, 204].includes((await del("chef", id)).status));
      assert.equal((await sql("SELECT count(*)::int AS n FROM wissen.chunk WHERE dokument_id = $1", [id]))[0].n, 0);
    });
  });
});
