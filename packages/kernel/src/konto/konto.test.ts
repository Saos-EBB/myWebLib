import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { erstelleHost, type Host } from "../http/host";
import { ladeKernel, type Kernel } from "../kernel";
import { defineModul } from "../manifest";
import { admin, testDb, TEST_PG, type TestDb } from "../testdb";
import { COOKIE, leseCookie } from "./cookie";
import { hashePasswort, passwortGeleakt, pruefePasswort } from "./passwort";

describe("Passwort und Cookie", () => {
  test("scrypt: richtig, falsch, kaputte Werte aus der DB ohne Ausnahme", async () => {
    const h = await hashePasswort("richtig-langes-pw");
    assert.match(h, /^scrypt\$32768\$/);
    assert.equal(await pruefePasswort("richtig-langes-pw", h), true);
    assert.equal(await pruefePasswort("falsch-langes-pw", h), false);
    for (const k of [null, "", "klartext", "scrypt$3$a$b", `scrypt$${2 ** 20}$c2FsdA==$aGFzaA==`, "scrypt$32768$$"]) {
      assert.equal(await pruefePasswort("x", k), false, String(k));
    }
  });

  test("Cookie: nur exakter Name und gültiges Format", () => {
    const t = "A".repeat(43);
    assert.equal(leseCookie(`a=1; ${COOKIE}=${t}`), t);
    assert.equal(leseCookie(`x${COOKIE}=${t}; ${COOKIE}_alt=${t}`), null);
    assert.equal(leseCookie(`${COOKIE}=kurz`), null);
    assert.equal(leseCookie(undefined), null);
  });

  test("Pwned Passwords: Treffer, Füllzeile mit 0, kein Treffer, Dienst weg", async () => {
    const sha1 = (s: string) => createHash("sha1").update(s).digest("hex").toUpperCase();
    const sha = sha1("passwort123");
    const anfragen: string[] = [];
    const s = createServer((req, res) => {
      anfragen.push(req.url!);
      res.end(`${sha.slice(5)}:${req.headers["add-padding"] === "true" ? 42 : 0}\r\n0000000000000000000000000000000000A:0\r\n`);
    });
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    const basis = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    try {
      assert.equal(await passwortGeleakt("passwort123", basis), true);
      assert.equal(await passwortGeleakt("etwas-anderes-langes", basis), false);
      // Nur das 5-Zeichen-Präfix geht raus.
      assert.deepEqual(anfragen, [`/range/${sha.slice(0, 5)}`, `/range/${sha1("etwas-anderes-langes").slice(0, 5)}`]);
    } finally {
      s.close();
    }
    assert.equal(await passwortGeleakt("x", "http://127.0.0.1:1"), null);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "kernel_konto_test";

describe("Konto gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const angelegt: unknown[] = [];
  const geloescht: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Konto-Events.", braucht: ["konto"], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: {
      "konto.angelegt": async (d) => { angelegt.push(d); },
      "konto.geloescht": async (d) => { geloescht.push(d); },
    } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "hoerer"]);
    k = await ladeKernel({
      manifeste: [hoerer], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true }, hoerer: {} } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (pfad: string, body?: unknown, cookie?: string) => fetch(url + pfad, {
    method: "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };

  test("Registrierung: gleiche Antwort für neu und vorhanden, Event konto.angelegt beim Hörer", async () => {
    const a = await post("/api/konto/registrieren", { email: " Anna@Example.at ", passwort: "langes-passwort-1", name: "Anna" });
    const b = await post("/api/konto/registrieren", { email: "anna@example.at", passwort: "anderes-passwort-2" });
    assert.equal(a.status, 202);
    assert.equal(b.status, 202);
    assert.deepEqual(await a.json(), await b.json());
    const n = await admin("SELECT id, email, name FROM konto.nutzer", DB);
    assert.deepEqual(n.rows.map((r) => [r.email, r.name]), [["anna@example.at", "Anna"]]);
    await warte(() => angelegt.length > 0);
    assert.deepEqual(angelegt, [{ id: n.rows[0].id }]);
    assert.equal((await post("/api/konto/registrieren", { email: "kein-mail", passwort: "langes-passwort-1" })).status, 400);
    assert.equal((await post("/api/konto/registrieren", { email: "b@example.at", passwort: "kurz" })).status, 400);
  });

  test("Login: falsches Passwort und unbekannte Mail gleiche Meldung und etwa gleich schnell", async () => {
    const zeiten = { falsch: [] as number[], unbekannt: [] as number[] };
    const meldungen = new Set<string>();
    for (let i = 0; i < 7; i++) {
      for (const [art, email] of [["falsch", "anna@example.at"], ["unbekannt", "niemand@example.at"]] as const) {
        const t0 = performance.now();
        const r = await post("/api/konto/anmelden", { email, passwort: "falsches-passwort" });
        zeiten[art].push(performance.now() - t0);
        assert.equal(r.status, 401);
        assert.equal(r.headers.get("set-cookie"), null);
        meldungen.add((await r.json()).fehler.nachricht);
      }
    }
    assert.equal(meldungen.size, 1);
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const [f, u] = [median(zeiten.falsch), median(zeiten.unbekannt)];
    assert.ok(u > f * 0.5 && u < f * 2, `falsch ${f.toFixed(0)} ms, unbekannt ${u.toFixed(0)} ms`);
    console.log(`# Login-Dauer (Median aus 7): falsches Passwort ${f.toFixed(0)} ms, unbekannte Mail ${u.toFixed(0)} ms`);
  });

  test("Login setzt httpOnly-Cookie, /ich, Abmelden macht die Sitzung ungültig", async () => {
    assert.equal((await fetch(`${url}/api/konto/ich`)).status, 401);
    const r = await post("/api/konto/anmelden", { email: "ANNA@example.at", passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    const sc = r.headers.get("set-cookie")!;
    assert.match(sc, new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600$`));
    const cookie = sc.split(";")[0]!;
    const ich = await fetch(`${url}/api/konto/ich`, { headers: { cookie } });
    assert.equal(ich.status, 200);
    assert.equal((await ich.json()).nutzer.email, "anna@example.at");
    const db = await admin("SELECT encode(token_hash, 'base64') AS h FROM konto.sitzungen", DB);
    assert.ok(db.rows.every((x) => !cookie.includes(x.h)), "nur der Hash liegt in der DB");
    const aus = await post("/api/konto/abmelden", undefined, cookie);
    assert.equal(aus.status, 204);
    assert.equal(aus.headers.get("set-cookie"), `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    assert.equal((await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).status, 401);
  });

  test("abgelaufene Sitzung gilt nicht; Export; Löschen entfernt Nutzer und Sitzungen, sendet konto.geloescht", async () => {
    const cookie = (await post("/api/konto/anmelden", { email: "anna@example.at", passwort: "langes-passwort-1" })).headers.get("set-cookie")!.split(";")[0]!;
    await admin("UPDATE konto.sitzungen SET ablauf = now() - interval '1 second'", DB);
    assert.equal((await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).status, 401);
    const konto = k.module.find((m) => m.manifest.name === "konto")!;
    const id = (await admin("SELECT id FROM konto.nutzer", DB)).rows[0].id as string;
    const daten = await konto.manifest.export!(id, konto.kontext) as { nutzer: { email: string }; sitzungen: unknown[] };
    assert.equal(daten.nutzer.email, "anna@example.at");
    assert.equal(daten.sitzungen.length, 1);
    await konto.manifest.loeschen!(id, konto.kontext);
    assert.equal((await admin("SELECT count(*)::int AS n FROM konto.sitzungen", DB)).rows[0].n, 0);
    assert.equal((await admin("SELECT count(*)::int AS n FROM konto.nutzer", DB)).rows[0].n, 0);
    await warte(() => geloescht.length > 0);
    assert.deepEqual(geloescht, [{ id }]);
  });

  test("Registrierung aus → 403; Modul namens konto lädt nicht", async () => {
    const k2 = await ladeKernel({ manifeste: [], tenant: { module: {} }, log: () => {} });
    const h2 = erstelleHost({ router: k2.router, log: () => {} });
    const u2 = `http://127.0.0.1:${(await h2.starten(0)).port}`;
    try {
      const r = await fetch(`${u2}/api/konto/registrieren`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.at", passwort: "langes-passwort-1" }),
      });
      assert.equal(r.status, 403);
    } finally {
      await h2.stoppen();
    }
    await assert.rejects(ladeKernel({ manifeste: [{ ...hoerer, name: "konto" }], tenant: { module: {} }, log: () => {} }), /Name gehört zum Kernel/);
  });
});

describe("Setup und Rechte gegen Postgres", { skip }, () => {
  const DB2 = "kernel_konto2_test";
  const TOKEN = "a".repeat(64);
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const geheim = defineModul({
    name: "geheim", version: "0.1.0", zweck: "Hat eine Route mit Recht.", braucht: [], rechte: ["geheim.lesen", "geheim.schreiben"],
    routen: () => [{ methode: "GET", pfad: "/api/geheim", recht: "geheim.lesen", handler: () => ({ ok: true }) }],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  });

  before(async () => {
    t = await testDb(DB2, ["konto", "geheim"]);
    k = await ladeKernel({
      manifeste: [geheim], log: () => {}, db: t.db, env: { SETUP_TOKEN: TOKEN },
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true }, geheim: {} } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (pfad: string, body: unknown, headers: Record<string, string> = {}) => fetch(url + pfad, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const owner = { email: "owner@example.at", passwort: "owner-passwort-1" };

  test("Setup: ohne oder mit falschem Token 403, zwei gleichzeitige → genau ein Owner, danach gesperrt", async () => {
    assert.equal((await post("/api/konto/setup", owner)).status, 403);
    assert.equal((await post("/api/konto/setup", owner, { "x-setup-token": "falsch" })).status, 403);
    const [a, b] = await Promise.all([
      post("/api/konto/setup", owner, { "x-setup-token": TOKEN }),
      post("/api/konto/setup", { ...owner, email: "zweiter@example.at" }, { "x-setup-token": TOKEN }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [201, 403]);
    const n = await admin("SELECT n.email FROM konto.nutzer n JOIN konto.nutzer_rollen r ON r.nutzer_id = n.id WHERE r.rolle = 'owner'", DB2);
    assert.equal(n.rowCount, 1);
    const spaet = await post("/api/konto/setup", { ...owner, email: "dritter@example.at" }, { "x-setup-token": TOKEN });
    assert.equal(spaet.status, 403);
    assert.match((await spaet.json()).fehler.nachricht, /bereits abgeschlossen/);
  });

  test("Owner hat alle Rechte aller aktiven Module", async () => {
    const email = (await admin("SELECT n.email FROM konto.nutzer n JOIN konto.nutzer_rollen r ON r.nutzer_id = n.id", DB2)).rows[0].email;
    const r = await post("/api/konto/anmelden", { email, passwort: owner.passwort });
    const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    const ich = await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json();
    assert.deepEqual(ich.rechte, ["geheim.lesen", "geheim.schreiben", "kernel.admin"]);
    assert.equal((await fetch(`${url}/api/geheim`, { headers: { cookie } })).status, 200);
  });

  test("Route ohne Recht → 403; Rolle gibt das Recht; Rechte ohne aktives Modul fallen weg", async () => {
    await post("/api/konto/registrieren", { email: "leser@example.at", passwort: "leser-passwort-1" });
    const cookie = (await post("/api/konto/anmelden", { email: "leser@example.at", passwort: "leser-passwort-1" })).headers.get("set-cookie")!.split(";")[0]!;
    assert.equal((await fetch(`${url}/api/geheim`)).status, 401);
    assert.equal((await fetch(`${url}/api/geheim`, { headers: { cookie } })).status, 403);
    await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('leser', '{geheim.lesen,altes-modul.x}')", DB2);
    await admin("INSERT INTO konto.nutzer_rollen SELECT id, 'leser' FROM konto.nutzer WHERE email = 'leser@example.at'", DB2);
    assert.equal((await fetch(`${url}/api/geheim`, { headers: { cookie } })).status, 200);
    assert.deepEqual((await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).rechte, ["geheim.lesen"]);
    await assert.rejects(admin("UPDATE konto.rollen SET rechte = '{geheim.lesen}' WHERE name = 'owner'", DB2), /check/);
  });

  test("ohne SETUP_TOKEN bleibt /setup zu; nach 10 Fehlversuchen auch mit richtigem Token", async () => {
    for (const env of [{}, { SETUP_TOKEN: TOKEN }]) {
      const k2 = await ladeKernel({ manifeste: [], tenant: { module: {} }, log: () => {}, env });
      const h2 = erstelleHost({ router: k2.router, log: () => {} });
      const u2 = `http://127.0.0.1:${(await h2.starten(0)).port}/api/konto/setup`;
      const versuch = (token: string) => fetch(u2, { method: "POST", headers: { "content-type": "application/json", "x-setup-token": token }, body: JSON.stringify(owner) });
      try {
        if (!("SETUP_TOKEN" in env)) { assert.equal((await versuch(TOKEN)).status, 403); continue; }
        for (let i = 0; i < 10; i++) assert.equal((await versuch("falsch")).status, 403);
        const r = await versuch(TOKEN);
        assert.equal(r.status, 403);
        assert.match((await r.json()).fehler.nachricht, /gesperrt/);
      } finally {
        await h2.stoppen();
      }
    }
  });
});
