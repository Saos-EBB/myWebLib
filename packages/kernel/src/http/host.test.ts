import assert from "node:assert/strict";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { Antwort, erstelleHost, type Host, type Nutzer } from "./host";
import { HttpFehler } from "./fehler";
import { Router, RoutenFehler } from "./router";

const leer = () => undefined;

describe("Router", () => {
  test("Regex, Sternchen, Großbuchstaben, leere Segmente werden abgelehnt", () => {
    for (const pfad of ["/a/(.*)", "/a/*", "/A", "/a//b", "/a/", "a", "/a/:id(\\d+)", "/a/:x-:y"]) {
      assert.throws(() => new Router().add({ methode: "GET", pfad, oeffentlich: true, handler: leer }), RoutenFehler, pfad);
    }
  });
  test("genau eins von recht oder oeffentlich", () => {
    assert.throws(() => new Router().add({ methode: "GET", pfad: "/a", handler: leer }), /genau eins/);
    assert.throws(() => new Router().add({ methode: "GET", pfad: "/a", recht: "x.y", oeffentlich: true, handler: leer }), /genau eins/);
  });
  test("doppelte Route, auch mit anderem Parameternamen", () => {
    const r = new Router().add({ methode: "GET", pfad: "/a/:id", oeffentlich: true, handler: leer });
    assert.throws(() => r.add({ methode: "GET", pfad: "/a/:name", oeffentlich: true, handler: leer }), /doppelt/);
  });
  test("roh nur mit POST/PUT, nicht mit body oder webhook, maxBytes > 0", () => {
    const r = { recht: "a.b", handler: leer } as const;
    assert.throws(() => new Router().add({ ...r, methode: "GET", pfad: "/a", roh: { maxBytes: 1 } }), RoutenFehler);
    assert.throws(() => new Router().add({ ...r, methode: "POST", pfad: "/a", roh: { maxBytes: 1 }, body: z.object({}) }), RoutenFehler);
    assert.throws(() => new Router().add({ ...r, methode: "POST", pfad: "/a", roh: { maxBytes: 1 }, webhook: leer }), RoutenFehler);
    assert.throws(() => new Router().add({ ...r, methode: "POST", pfad: "/a", roh: { maxBytes: 0 } }), RoutenFehler);
    new Router().add({ ...r, methode: "PUT", pfad: "/a", roh: { maxBytes: 1 } });
  });
  test("GET mit Body-Schema wird abgelehnt", () => {
    assert.throws(() => new Router().add({ methode: "GET", pfad: "/a", oeffentlich: true, body: z.object({}), handler: leer }), /GET hat keinen Body/);
  });
  test("festes Segment gewinnt gegen Parameter, egal in welcher Reihenfolge registriert", () => {
    const r = new Router()
      .add({ methode: "GET", pfad: "/a/:id", oeffentlich: true, handler: () => "param" })
      .add({ methode: "GET", pfad: "/a/neu", oeffentlich: true, handler: () => "fest" });
    const t = r.finde("GET", ["a", "neu"]);
    assert.ok(t && "route" in t);
    assert.equal(t.route.pfad, "/a/neu");
  });
});

describe("Host", () => {
  let host: Host;
  let basis: string;
  const logs: string[] = [];
  const nutzer: Record<string, Nutzer> = {
    "anna": { id: "anna", rechte: new Set(["notiz.schreiben"]) },
    "bert": { id: "bert", rechte: new Set() },
  };

  before(async () => {
    const router = new Router()
      .add({ methode: "GET", pfad: "/", oeffentlich: true, handler: () => ({ ok: true }) })
      .add({
        methode: "GET", pfad: "/api/notiz/:id", oeffentlich: true,
        query: z.object({ voll: z.enum(["ja", "nein"]).default("nein") }),
        handler: (a) => ({ id: a.params.id, voll: a.query.voll }),
      })
      .add({
        methode: "PUT", pfad: "/api/notiz/:id", recht: "notiz.schreiben",
        body: z.object({ text: z.string().max(10) }),
        handler: (a) => ({ id: a.params.id, text: a.body.text, von: a.nutzer!.id }),
      })
      .add({
        methode: "POST", pfad: "/api/datei", recht: "notiz.schreiben", roh: { maxBytes: 300, typen: ["image/png", "application/octet-stream"] },
        handler: (a) => ({ bytes: (a.body as Buffer).length, erstes: (a.body as Buffer)[0] }),
      })
      .add({ methode: "POST", pfad: "/api/leer", oeffentlich: true, handler: () => new Antwort(201, { angelegt: true }, { Location: "/x" }) })
      .add({ methode: "DELETE", pfad: "/api/notiz/:id", recht: "notiz.schreiben", handler: leer })
      .add({ methode: "GET", pfad: "/api/kaputt", oeffentlich: true, handler: () => { throw new Error("geheimes Detail"); } })
      .add({ methode: "GET", pfad: "/api/verboten", oeffentlich: true, handler: () => { throw new HttpFehler("verboten", "nein"); } })
      .add({ methode: "GET", pfad: "/api/belegt", oeffentlich: true, handler: () => { throw new HttpFehler("konflikt", "belegt"); } });
    host = erstelleHost({
      router,
      erlaubteOrigins: ["https://halde.example"],
      authentifiziere: async (req) => nutzer[String(req.headers["x-test-nutzer"])] ?? null,
      log: (_s, n) => { logs.push(n); },
      limits: { bodyBytes: 100 },
    });
    const a = await host.starten(0);
    basis = `http://127.0.0.1:${a.port}`;
  });
  after(async () => { await host.stoppen(); });

  const json = { "content-type": "application/json" };

  test("GET mit Parameter und Query-Default, Sicherheits-Header", async () => {
    const r = await fetch(`${basis}/api/notiz/a%20b`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { id: "a b", voll: "nein" });
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.match(r.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
  });
  test("Query gegen Schema: falscher Wert → 400 mit Details", async () => {
    const r = await fetch(`${basis}/api/notiz/1?voll=vielleicht`);
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.equal(b.fehler.code, "ungueltig");
    assert.equal(b.fehler.details[0].pfad, "voll");
  });
  test("404 und 405 mit Allow", async () => {
    assert.equal((await fetch(`${basis}/gibts/nicht`)).status, 404);
    const r = await fetch(`${basis}/api/leer`);
    assert.equal(r.status, 405);
    assert.equal(r.headers.get("allow"), "POST");
  });
  test("ohne Login 401, ohne Recht 403, mit Recht 200", async () => {
    const body = JSON.stringify({ text: "hallo" });
    assert.equal((await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: json, body })).status, 401);
    assert.equal((await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: { ...json, "x-test-nutzer": "bert" }, body })).status, 403);
    const r = await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: { ...json, "x-test-nutzer": "anna" }, body });
    assert.deepEqual(await r.json(), { id: "1", text: "hallo", von: "anna" });
  });
  test("Body: kaputtes JSON 400, falscher Typ 415, Schema 400, zu groß 413", async () => {
    const h = { ...json, "x-test-nutzer": "anna" };
    let r = await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: h, body: "{kaputt" });
    assert.equal((await r.json()).fehler.code, "json_kaputt");
    r = await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: { "x-test-nutzer": "anna", "content-type": "application/x-www-form-urlencoded" }, body: "text=a" });
    assert.equal(r.status, 415);
    r = await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: h, body: JSON.stringify({ text: "viel zu langer text" }) });
    assert.equal(r.status, 400);
    r = await fetch(`${basis}/api/notiz/1`, { method: "PUT", headers: h, body: JSON.stringify({ text: "x".repeat(200) }) });
    assert.equal(r.status, 413);
    assert.equal(r.headers.get("connection"), "close");
  });
  test("roh: Bytes als Buffer, eigenes Limit statt global, Typ 415, leer 400, ohne Recht 403", async () => {
    const h = { "x-test-nutzer": "anna", "content-type": "image/png" };
    let r = await fetch(`${basis}/api/datei`, { method: "POST", headers: h, body: Buffer.alloc(250, 0x89) });
    assert.deepEqual(await r.json(), { bytes: 250, erstes: 0x89 }); // über dem globalen Limit 100, unter roh.maxBytes
    r = await fetch(`${basis}/api/datei`, { method: "POST", headers: { ...h, "content-type": "application/octet-stream; x=1" }, body: Buffer.from("{") });
    assert.equal(r.status, 200); // kein JSON-Parsen
    r = await fetch(`${basis}/api/datei`, { method: "POST", headers: h, body: Buffer.alloc(301) });
    assert.equal(r.status, 413);
    r = await fetch(`${basis}/api/datei`, { method: "POST", headers: { ...h, "content-type": "text/html" }, body: "<b>" });
    assert.equal(r.status, 415);
    r = await fetch(`${basis}/api/datei`, { method: "POST", headers: h });
    assert.equal(r.status, 400);
    r = await fetch(`${basis}/api/datei`, { method: "POST", headers: { ...h, "x-test-nutzer": "bert" }, body: "x" });
    assert.equal(r.status, 403);
  });
  test("Route ohne Body-Schema lehnt Body ab", async () => {
    const r = await fetch(`${basis}/api/leer`, { method: "POST", headers: json, body: "{}" });
    assert.equal(r.status, 400);
  });
  test("eigene Antwort mit Status und Header, DELETE ohne Rückgabe = 204", async () => {
    let r = await fetch(`${basis}/api/leer`, { method: "POST" });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get("location"), "/x");
    r = await fetch(`${basis}/api/notiz/1`, { method: "DELETE", headers: { "x-test-nutzer": "anna" } });
    assert.equal(r.status, 204);
  });
  test("schreibend von fremdem Origin oder fremder Site → 403, eigener Origin ok", async () => {
    assert.equal((await fetch(`${basis}/api/leer`, { method: "POST", headers: { origin: "https://boese.example" } })).status, 403);
    assert.equal((await fetch(`${basis}/api/leer`, { method: "POST", headers: { "sec-fetch-site": "same-site" } })).status, 403);
    assert.equal((await fetch(`${basis}/api/leer`, { method: "POST", headers: { origin: "https://halde.example" } })).status, 201);
  });
  test("Fehler in Route → 500 ohne Details, Server lebt weiter; HttpFehler behält Code", async () => {
    const r = await fetch(`${basis}/api/kaputt`);
    assert.equal(r.status, 500);
    assert.doesNotMatch(await r.text(), /geheimes Detail/);
    assert.ok(logs.includes("Fehler in Route"));
    assert.equal((await fetch(`${basis}/api/verboten`)).status, 403);
    const belegt = await fetch(`${basis}/api/belegt`);
    assert.equal(belegt.status, 409);
    assert.equal((await belegt.json()).fehler.code, "konflikt");
    assert.equal((await fetch(`${basis}/`)).status, 200);
  });
  test("Header __proto__ und kaputt kodierter Pfad bringen den Server nicht zum Absturz", async () => {
    // Roh über TCP, damit der Header wirklich so auf der Leitung steht (ein Objekt-Literal { __proto__: … } setzt keinen Header).
    const antwort = await new Promise<string>((ok, fehler) => {
      const u = new URL(basis);
      const s = connect(Number(u.port), u.hostname, () => s.end("GET / HTTP/1.1\r\nHost: x\r\n__proto__: x\r\nConnection: close\r\n\r\n"));
      let daten = "";
      s.on("data", (d) => { daten += d; }).on("end", () => ok(daten)).on("error", fehler);
    });
    assert.match(antwort, /^HTTP\/1\.1 200 /);
    assert.equal((await fetch(`${basis}/api/notiz/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${basis}/`)).status, 200);
  });
});

describe("Stoppen", () => {
  test("laufende Anfrage wird fertig und bekommt Connection: close, danach Stopp-Hooks", async () => {
    let fertig: () => void = () => {};
    const reihenfolge: string[] = [];
    const host = erstelleHost({
      router: new Router().add({ methode: "GET", pfad: "/langsam", oeffentlich: true, handler: () => new Promise((ok) => { fertig = () => ok({ ok: 1 }); }) }),
      log: () => {},
    });
    host.beiStopp(() => { reihenfolge.push("pool zu"); });
    const { port } = await host.starten(0);
    const antwort = fetch(`http://127.0.0.1:${port}/langsam`);
    await new Promise((r) => setTimeout(r, 50));
    const gestoppt = host.stoppen().then(() => reihenfolge.push("gestoppt"));
    await new Promise((r) => setTimeout(r, 20));
    reihenfolge.push("antwort");
    fertig();
    const r = await antwort;
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("connection"), "close");
    await gestoppt;
    assert.deepEqual(reihenfolge, ["antwort", "pool zu", "gestoppt"]);
  });
});

describe("Beschuss jeder Route", () => {
  test("zu großer Body und kaputtes JSON auf jede schreibende Route: nie 500", async () => {
    const router = new Router()
      .add({ methode: "POST", pfad: "/a", oeffentlich: true, body: z.object({ x: z.number() }), handler: () => ({}) })
      .add({ methode: "PUT", pfad: "/b/:id", recht: "b.schreiben", body: z.array(z.string()), handler: () => ({}) })
      .add({ methode: "PATCH", pfad: "/c", oeffentlich: true, body: z.object({}).strict(), handler: () => ({}) })
      .add({ methode: "DELETE", pfad: "/d", oeffentlich: true, handler: () => undefined });
    const host = erstelleHost({ router, log: () => {}, limits: { bodyBytes: 64 }, authentifiziere: async () => ({ id: "x", rechte: new Set(["b.schreiben"]) }) });
    const { port } = await host.starten(0);
    try {
      for (const route of router.routen) {
        const pfad = route.pfad.replace(/:[a-zA-Z]+/g, "1");
        for (const body of ["x".repeat(500), "{kaputt", "[", "null", '{"__proto__":{"x":1}}']) {
          const r = await fetch(`http://127.0.0.1:${port}${pfad}`, { method: route.methode, headers: { "content-type": "application/json" }, body });
          assert.ok(r.status >= 400 && r.status < 500, `${route.methode} ${pfad} mit ${body.slice(0, 10)} → ${r.status}`);
        }
      }
    } finally {
      await host.stoppen();
    }
  });
});
