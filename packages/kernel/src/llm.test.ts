import { describe, test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { llmStructured, llmEmbed, LlmAntwortUngueltig, LlmZeitueberschreitung } from "./index";

const schema = z.object({ titel: z.string(), anzahl: z.number().int() }).strict();

interface Aufruf { url: string; methode: string; body: any }
let aufrufe: Aufruf[] = [];
let antworten: string[] = [];
let server: Server;
let url: string;
let verzoegerungMs = 0;

before(async () => {
  server = createServer((req, res) => {
    const teile: Buffer[] = [];
    req.on("data", (c) => teile.push(c));
    req.on("end", () => {
      aufrufe.push({ url: req.url ?? "", methode: req.method ?? "", body: JSON.parse(Buffer.concat(teile).toString("utf8")) });
      const content = antworten.shift() ?? "";
      res.setHeader("content-type", "application/json");
      const senden = () => { if (!res.destroyed) res.end(JSON.stringify({ message: { role: "assistant", content }, done: true })); };
      if (verzoegerungMs > 0) setTimeout(senden, verzoegerungMs); else senden();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { aufrufe = []; antworten = []; verzoegerungMs = 0; });

describe("A1 llmStructured", () => {
  test("gültige Antwort liefert das geparste Objekt", async () => {
    antworten = [JSON.stringify({ titel: "Hallo", anzahl: 3 })];
    const r = await llmStructured({ model: "m1", schema, prompt: "Gib was zurück", url });
    assert.deepEqual(r, { titel: "Hallo", anzahl: 3 });
    assert.equal(aufrufe.length, 1);
  });

  test("Request: Pfad, Modell, format, stream, temperature, Prompt", async () => {
    antworten = [JSON.stringify({ titel: "a", anzahl: 1 })];
    await llmStructured({ model: "m1", schema, prompt: "Mein Prompt", url });
    const a = aufrufe[0];
    assert.equal(a.methode, "POST");
    assert.equal(a.url, "/api/chat");
    assert.equal(a.body.model, "m1");
    assert.deepEqual(a.body.format, z.toJSONSchema(schema));
    assert.equal(a.body.stream, false);
    assert.equal(a.body.options.temperature, 0);
    assert.equal(a.body.messages[0].role, "user");
    assert.equal(a.body.messages[0].content, "Mein Prompt");
  });

  test("images werden durchgereicht", async () => {
    antworten = [JSON.stringify({ titel: "a", anzahl: 1 })];
    await llmStructured({ model: "m1", schema, prompt: "Bild", images: ["QUJD", "REVG"], url });
    assert.deepEqual(aufrufe[0].body.messages[0].images, ["QUJD", "REVG"]);
  });

  test("erste Antwort ungültig, zweite gültig: Objekt nach genau 2 Aufrufen", async () => {
    antworten = ["das ist kein json", JSON.stringify({ titel: "ok", anzahl: 2 })];
    const r = await llmStructured({ model: "m1", schema, prompt: "p", url });
    assert.deepEqual(r, { titel: "ok", anzahl: 2 });
    assert.equal(aufrufe.length, 2);
  });

  test("erste Antwort verletzt das Schema, zweite gültig", async () => {
    antworten = [JSON.stringify({ titel: 5 }), JSON.stringify({ titel: "ok", anzahl: 2 })];
    const r = await llmStructured({ model: "m1", schema, prompt: "p", url });
    assert.deepEqual(r, { titel: "ok", anzahl: 2 });
    assert.equal(aufrufe.length, 2);
  });

  test("beide Antworten kein JSON: LlmAntwortUngueltig, genau 2 Aufrufe", async () => {
    antworten = ["nix", "immer noch nix", JSON.stringify({ titel: "zu spät", anzahl: 1 })];
    await assert.rejects(llmStructured({ model: "m1", schema, prompt: "p", url }), (e: unknown) => {
      assert.ok(e instanceof LlmAntwortUngueltig);
      assert.ok(e instanceof Error);
      return true;
    });
    assert.equal(aufrufe.length, 2);
  });

  test("beide Antworten verletzen das Schema: LlmAntwortUngueltig, genau 2 Aufrufe", async () => {
    antworten = [JSON.stringify({ titel: 1 }), JSON.stringify({ anzahl: "x" }), JSON.stringify({ titel: "a", anzahl: 1 })];
    await assert.rejects(llmStructured({ model: "m1", schema, prompt: "p", url }), LlmAntwortUngueltig);
    assert.equal(aufrufe.length, 2);
  });
});

describe("A5v llmStructured timeoutMs", () => {
  test("Antwort langsamer als timeoutMs: LlmZeitueberschreitung, genau 1 Anfrage (keine Wiederholung)", async () => {
    verzoegerungMs = 1000;
    antworten = [JSON.stringify({ titel: "a", anzahl: 1 }), JSON.stringify({ titel: "b", anzahl: 2 })];
    await assert.rejects(llmStructured({ model: "m1", schema, prompt: "p", url, timeoutMs: 150 }), (e: unknown) => {
      assert.ok(e instanceof LlmZeitueberschreitung);
      assert.ok(e instanceof Error);
      assert.ok(!(e instanceof LlmAntwortUngueltig));
      return true;
    });
    assert.equal(aufrufe.length, 1);
  });

  test("schnelle Antwort mit timeoutMs: normales Ergebnis", async () => {
    antworten = [JSON.stringify({ titel: "ok", anzahl: 1 })];
    assert.deepEqual(await llmStructured({ model: "m1", schema, prompt: "p", url, timeoutMs: 5000 }), { titel: "ok", anzahl: 1 });
  });

  test("ohne timeoutMs: langsame Antwort wird abgewartet", async () => {
    verzoegerungMs = 400;
    antworten = [JSON.stringify({ titel: "spät", anzahl: 1 })];
    assert.deepEqual(await llmStructured({ model: "m1", schema, prompt: "p", url }), { titel: "spät", anzahl: 1 });
    assert.equal(aufrufe.length, 1);
  });
});

describe("A6 llmEmbed", () => {
  let es: Server;
  let eurl: string;
  let eaufrufe: Aufruf[] = [];
  let eantwort: unknown = {};
  before(async () => {
    es = createServer((req, res) => {
      const teile: Buffer[] = [];
      req.on("data", (c) => teile.push(c));
      req.on("end", () => {
        eaufrufe.push({ url: req.url ?? "", methode: req.method ?? "", body: JSON.parse(Buffer.concat(teile).toString("utf8")) });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(eantwort));
      });
    });
    await new Promise<void>((r) => es.listen(0, "127.0.0.1", r));
    eurl = `http://127.0.0.1:${(es.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => es.close(() => r())));
  beforeEach(() => { eaufrufe = []; eantwort = {}; });

  test("liefert ein Vektor-Array je Eingabe; Request an /api/embed mit model und input", async () => {
    eantwort = { model: "e1", embeddings: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]] };
    const r = await llmEmbed({ model: "e1", input: ["eins", "zwei"], url: eurl });
    assert.deepEqual(r, [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]]);
    assert.equal(eaufrufe.length, 1);
    assert.equal(eaufrufe[0].methode, "POST");
    assert.equal(eaufrufe[0].url, "/api/embed");
    assert.equal(eaufrufe[0].body.model, "e1");
    assert.deepEqual(eaufrufe[0].body.input, ["eins", "zwei"]);
  });

  test("falsche Anzahl Vektoren → Fehler", async () => {
    eantwort = { embeddings: [[0.1, 0.2]] };
    await assert.rejects(llmEmbed({ model: "e1", input: ["a", "b"], url: eurl }));
  });

  test("embeddings kein Array → Fehler", async () => {
    eantwort = { embeddings: "nope" };
    await assert.rejects(llmEmbed({ model: "e1", input: ["a"], url: eurl }));
  });

  test("Antwort ohne embeddings oder mit Nicht-Zahlen → Fehler", async () => {
    eantwort = { foo: 1 };
    await assert.rejects(llmEmbed({ model: "e1", input: ["a"], url: eurl }));
    eantwort = { embeddings: [["x", "y"]] };
    await assert.rejects(llmEmbed({ model: "e1", input: ["a"], url: eurl }));
  });
});
