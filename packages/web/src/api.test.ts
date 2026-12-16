import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import kernel from "@mylib/kernel";
import { z } from "zod";
import { ApiFehler, erstelleApi, ladeUi } from "./api.js";

const { defineModul, erstelleHost, ladeKernel } = kernel;

// Echter Kernel-Host, damit Fehlerformat und Codes nicht nur behauptet sind.
const demo = defineModul({
  name: "demo", version: "0.1.0", zweck: "Test.", braucht: [], rechte: ["demo.schreiben"], migrationen: [], daten: "keine", smoke: async () => {},
  ui: { navigation: [{ label: "Neu", pfad: "/demo/neu", recht: "demo.schreiben" }] },
  routen: () => [
    { methode: "GET", pfad: "/api/demo/frei", oeffentlich: true, query: z.object({ q: z.string().optional() }), handler: (a) => ({ q: a.query.q ?? null }) },
    { methode: "POST", pfad: "/api/demo/eintrag", recht: "demo.schreiben", body: z.object({ n: z.number() }), handler: (a) => ({ doppelt: a.body.n * 2 }) },
    { methode: "DELETE", pfad: "/api/demo/eintrag", recht: "demo.schreiben", handler: () => undefined },
    { methode: "GET", pfad: "/api/demo/kopf", oeffentlich: true, handler: (a) => ({ schluessel: a.req.headers["idempotency-key"] ?? null, accept: a.req.headers.accept ?? null }) },
  ],
});

let basis = "";
let stopp: () => Promise<void>;
let cookie = "";
const api = (bei401?: () => void) => erstelleApi({
  fetch: (url, init) => fetch(basis + String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), cookie } }),
  beiNichtAngemeldet: bei401,
});

before(async () => {
  const k = await ladeKernel({ manifeste: [demo], tenant: { module: { demo: {} } }, log: () => {} });
  const host = erstelleHost({ router: k.router, log: () => {},
    authentifiziere: async (req) => (req.headers.cookie === "s=autor" ? { id: "u1", rechte: new Set(["demo.schreiben"]) } : req.headers.cookie === "s=leser" ? { id: "u2", rechte: new Set() } : null) });
  const { port } = await host.starten(0);
  basis = `http://127.0.0.1:${port}`;
  stopp = () => host.stoppen();
});
after(() => stopp());

describe("fetch-Wrapper gegen echten Kernel", () => {
  test("GET mit query, POST mit JSON, 204 → undefined", async () => {
    cookie = "s=autor";
    assert.deepEqual(await api()("/api/demo/frei", { query: { q: "ä&b", leer: undefined } }), { q: "ä&b" });
    assert.deepEqual(await api()("/api/demo/eintrag", { body: { n: 21 } }), { doppelt: 42 });
    assert.equal(await api()("/api/demo/eintrag", { methode: "DELETE" }), undefined);
  });

  test("headers: Idempotency-Key kommt an, Accept bleibt vom Wrapper", async () => {
    assert.deepEqual(await api()("/api/demo/kopf", { headers: { "Idempotency-Key": "abc12345", Accept: "text/plain" } }), { schluessel: "abc12345", accept: "application/json" });
    assert.deepEqual(await api()("/api/demo/kopf"), { schluessel: null, accept: "application/json" });
  });

  test("Fehlercodes: 401 ruft beiNichtAngemeldet, 403, 400 mit details, 404", async () => {
    const fange = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ApiFehler; } assert.fail("kein Fehler"); };
    let abgemeldet = 0;
    cookie = "";
    const e401 = await fange(api(() => abgemeldet++)("/api/demo/eintrag", { body: { n: 1 } }));
    assert.equal(e401.code, "nicht_angemeldet");
    assert.equal(e401.status, 401);
    assert.equal(abgemeldet, 1);
    assert.match(e401.requestId!, /./);
    cookie = "s=leser";
    assert.equal((await fange(api()("/api/demo/eintrag", { body: { n: 1 } }))).code, "verboten");
    cookie = "s=autor";
    const e400 = await fange(api()("/api/demo/eintrag", { body: { n: "x" } }));
    assert.equal(e400.code, "ungueltig");
    assert.ok(e400.details, "details aus zod");
    assert.equal((await fange(api()("/api/demo/gibtsnicht"))).code, "nicht_gefunden");
    assert.ok(e400 instanceof ApiFehler);
  });

  test("ladeUi: Navigation und Rechte je Nutzer", async () => {
    cookie = "";
    const gast = await ladeUi(api());
    assert.equal(gast.angemeldet, false);
    assert.deepEqual(gast.navigation, []);
    cookie = "s=autor";
    const autor = await ladeUi(api());
    assert.deepEqual(autor.rechte, ["demo.schreiben"]);
    assert.deepEqual(autor.navigation.map((n) => n.pfad), ["/demo/neu"]);
  });
});

describe("fetch-Wrapper ohne Server", () => {
  test("Cookie nur same-origin, nur /api/, Netzfehler und kaputte Antwort", async () => {
    let init: RequestInit | undefined;
    const a = erstelleApi({ fetch: async (_u, i) => { init = i; return new Response("<html>", { status: 502 }); } });
    await assert.rejects(a("/api/x"), (e: ApiFehler) => e.code === "antwort_kaputt" && e.status === 502);
    assert.equal(init?.credentials, "same-origin");
    await assert.rejects(a("https://fremd.test/api/x"), /nicht unter \/api\//);
    const netz = erstelleApi({ fetch: async () => { throw new TypeError("fetch failed"); } });
    await assert.rejects(netz("/api/x"), (e: ApiFehler) => e.code === "netz" && e.status === 0);
    const ok = erstelleApi({ fetch: async () => new Response("kein json", { status: 200 }) });
    await assert.rejects(ok("/api/x"), (e: ApiFehler) => e.code === "antwort_kaputt");
  });
});
