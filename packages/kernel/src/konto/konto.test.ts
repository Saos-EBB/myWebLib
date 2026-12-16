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
import { TestAuthenticator } from "./test-authenticator";
import { base32, base32Lesen, passenderSchritt, schrittJetzt, totpCode } from "./totp";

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

describe("TOTP (RFC 6238)", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  test("Testvektoren aus RFC 6238 Anhang B (SHA1, 8 Stellen)", () => {
    assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    assert.deepEqual(base32Lesen(secret).toString(), "12345678901234567890");
    for (const [t, code] of [[59, "94287082"], [1111111109, "07081804"], [1234567890, "89005924"], [2000000000, "69279037"]] as const) {
      assert.equal(totpCode(secret, Math.floor(t / 30), 8), code, String(t));
    }
  });
  test("passt ±1 Schritt, nicht ±2, nur 6 Ziffern", () => {
    const ms = 1_700_000_000_000;
    const s = schrittJetzt(ms);
    assert.equal(passenderSchritt(secret, totpCode(secret, s + 1), ms), s + 1);
    assert.equal(passenderSchritt(secret, totpCode(secret, s - 1), ms), s - 1);
    assert.equal(passenderSchritt(secret, totpCode(secret, s + 2), ms), null);
    assert.equal(passenderSchritt(secret, "12345", ms), null);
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
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, hoerer: {} } },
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
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, geheim: {} } },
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
    assert.deepEqual(ich.rechte, ["dsgvo.rechtstexte", "geheim.lesen", "geheim.schreiben", "kernel.admin", "konto.admin"]);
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

describe("Zwei-Faktor gegen Postgres", { skip }, () => {
  const DB3 = "kernel_konto3_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const pw = "zweifaktor-passwort-1";
  const email = "zf@example.at";

  before(async () => {
    t = await testDb(DB3, ["konto"]);
    k = await ladeKernel({ manifeste: [], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000, aussteller: "Halde" } } } });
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
  const keks = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
  let secret = "";
  let backup: string[] = [];

  test("einrichten → bestätigen liefert 10 Backup-Codes; ohne Login 401; zweimal einrichten geht nicht", async () => {
    await post("/api/konto/registrieren", { email, passwort: pw });
    const cookie = keks(await post("/api/konto/anmelden", { email, passwort: pw }));
    assert.equal((await post("/api/konto/totp/einrichten")).status, 401);
    const e = await (await post("/api/konto/totp/einrichten", undefined, cookie)).json();
    secret = e.secret;
    assert.match(e.uri, /^otpauth:\/\/totp\/Halde%3Azf%40example\.at\?secret=[A-Z2-7]{32}&issuer=Halde&/);
    assert.equal((await post("/api/konto/totp/bestaetigen", { code: "000000" }, cookie)).status, 400);
    const b = await post("/api/konto/totp/bestaetigen", { code: totpCode(secret, schrittJetzt()) }, cookie);
    assert.equal(b.status, 200);
    backup = (await b.json()).backupCodes;
    assert.equal(backup.length, 10);
    assert.ok(backup.every((x) => /^[a-km-np-z2-9]{10}$/.test(x)));
    assert.equal((await post("/api/konto/totp/einrichten", undefined, cookie)).status, 400);
    assert.equal((await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).zweiFaktor, true);
    const db = await admin("SELECT backup_codes FROM konto.totp", DB3);
    assert.ok(!db.rows[0].backup_codes.includes(backup[0]), "nur Hashes in der DB");
  });

  test("Login: Passwort gibt nur ein Ticket; Code gilt einmal; Backup-Code einmal", async () => {
    const r = await post("/api/konto/anmelden", { email, passwort: pw });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    const { zweiterFaktor, ticket } = await r.json();
    assert.equal(zweiterFaktor, true);
    // Der Code aus dem Bestätigen ist verbraucht (Replay).
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: totpCode(secret, schrittJetzt()) })).status, 401);
    const neu = totpCode(secret, schrittJetzt() + 1);
    const ok = await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: neu });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("set-cookie")!, /^mylib_sitzung=/);
    // Ticket ist weg, und derselbe Code mit neuem Ticket auch.
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: neu })).status, 401);
    const t2 = (await (await post("/api/konto/anmelden", { email, passwort: pw })).json()).ticket;
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket: t2, code: neu })).status, 401);
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket: t2, code: backup[0] })).status, 200);
    const t3 = (await (await post("/api/konto/anmelden", { email, passwort: pw })).json()).ticket;
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket: t3, code: backup[0] })).status, 401);
  });

  test("nach 5 Fehlversuchen ist das Ticket verbraucht, auch mit richtigem Code", async () => {
    const ticket = (await (await post("/api/konto/anmelden", { email, passwort: pw })).json()).ticket;
    for (let i = 0; i < 5; i++) assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: "falsch" })).status, 401);
    assert.equal((await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: backup[1] })).status, 401);
  });

  test("abschalten nur mit Passwort und Code, danach Login ohne Ticket", async () => {
    const ticket = (await (await post("/api/konto/anmelden", { email, passwort: pw })).json()).ticket;
    const cookie = keks(await post("/api/konto/anmelden/zweiter-faktor", { ticket, code: backup[2] }));
    assert.equal((await post("/api/konto/totp/abschalten", { passwort: "falsch-falsch", code: backup[3] }, cookie)).status, 403);
    assert.equal((await post("/api/konto/totp/abschalten", { passwort: pw, code: "123456" }, cookie)).status, 403);
    assert.equal((await post("/api/konto/totp/abschalten", { passwort: pw, code: backup[4] }, cookie)).status, 204);
    const r = await post("/api/konto/anmelden", { email, passwort: pw });
    assert.match(r.headers.get("set-cookie")!, /^mylib_sitzung=/);
  });
});

describe("Passkeys gegen Postgres (Software-Authenticator, echte Prüfung)", { skip }, () => {
  const DB4 = "kernel_konto4_test";
  const ORIGIN = "https://halde.example";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const pw = "passkey-passwort-1";
  const email = "pk@example.at";

  before(async () => {
    t = await testDb(DB4, ["konto"]);
    k = await ladeKernel({ manifeste: [], log: () => {}, db: t.db, tenant: { module: { konto: {
      registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000, passkeys: { rpId: "halde.example", origin: ORIGIN, rpName: "Halde" },
    } } } });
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
  const keks = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
  const geraet = new TestAuthenticator("halde.example", ORIGIN);
  let cookie = "";

  test("registrieren nur angemeldet; falsche Herkunft und wiederholte Challenge abgelehnt", async () => {
    await post("/api/konto/registrieren", { email, passwort: pw });
    cookie = keks(await post("/api/konto/anmelden", { email, passwort: pw }));
    assert.equal((await post("/api/konto/passkeys/registrieren/optionen")).status, 401);
    let o = await (await post("/api/konto/passkeys/registrieren/optionen", undefined, cookie)).json();
    assert.equal(o.rp.id, "halde.example");
    assert.equal(o.authenticatorSelection.userVerification, "required");
    assert.equal((await post("/api/konto/passkeys/registrieren", { antwort: geraet.registrieren(o, "https://boese.example") }, cookie)).status, 400);
    // Die Challenge ist nach dem Fehlversuch verbraucht.
    assert.equal((await post("/api/konto/passkeys/registrieren", { antwort: geraet.registrieren(o) }, cookie)).status, 400);
    o = await (await post("/api/konto/passkeys/registrieren/optionen", undefined, cookie)).json();
    const r = await post("/api/konto/passkeys/registrieren", { antwort: geraet.registrieren(o), name: "Testgerät" }, cookie);
    assert.equal(r.status, 201);
    const liste = await (await fetch(`${url}/api/konto/passkeys`, { headers: { cookie } })).json();
    assert.deepEqual(liste.map((p: { name: string }) => p.name), ["Testgerät"]);
    // Zweites Mal: das Gerät steht in excludeCredentials.
    o = await (await post("/api/konto/passkeys/registrieren/optionen", undefined, cookie)).json();
    assert.deepEqual(o.excludeCredentials.map((x: { id: string }) => x.id), [geraet.registrieren(o).id]);
  });

  test("anmelden ohne Namen setzt Sitzung; Wiederholung, ohne Nutzerprüfung, unbekannter Passkey → 401", async () => {
    let o = await (await post("/api/konto/passkeys/anmelden/optionen")).json();
    assert.equal(o.allowCredentials, undefined);
    const antwort = geraet.anmelden(o);
    const r = await post("/api/konto/passkeys/anmelden", { antwort });
    assert.equal(r.status, 200);
    const c = keks(r);
    assert.equal((await (await fetch(`${url}/api/konto/ich`, { headers: { cookie: c } })).json()).nutzer.email, email);
    assert.equal((await post("/api/konto/passkeys/anmelden", { antwort })).status, 401);
    geraet.uv = false;
    o = await (await post("/api/konto/passkeys/anmelden/optionen")).json();
    assert.equal((await post("/api/konto/passkeys/anmelden", { antwort: geraet.anmelden(o) })).status, 401);
    geraet.uv = true;
    const fremd = new TestAuthenticator("halde.example", ORIGIN);
    o = await (await post("/api/konto/passkeys/anmelden/optionen")).json();
    assert.equal((await post("/api/konto/passkeys/anmelden", { antwort: fremd.anmelden(o) })).status, 401);
    const z = await admin("SELECT zaehler, benutzt IS NOT NULL AS benutzt FROM konto.passkeys", DB4);
    assert.deepEqual(z.rows, [{ zaehler: "1", benutzt: true }]);
  });

  test("löschen nur den eigenen; danach geht Anmelden nicht mehr; ohne Config 404", async () => {
    const id = (await (await fetch(`${url}/api/konto/passkeys`, { headers: { cookie } })).json())[0].id;
    assert.equal((await fetch(`${url}/api/konto/passkeys/${id}`, { method: "DELETE" })).status, 401);
    assert.equal((await fetch(`${url}/api/konto/passkeys/${id}`, { method: "DELETE", headers: { cookie } })).status, 204);
    const o = await (await post("/api/konto/passkeys/anmelden/optionen")).json();
    assert.equal((await post("/api/konto/passkeys/anmelden", { antwort: geraet.anmelden(o) })).status, 401);
    const k2 = await ladeKernel({ manifeste: [], tenant: { module: {} }, log: () => {} });
    const h2 = erstelleHost({ router: k2.router, log: () => {} });
    const u2 = `http://127.0.0.1:${(await h2.starten(0)).port}`;
    try {
      assert.equal((await fetch(`${u2}/api/konto/passkeys/anmelden/optionen`, { method: "POST" })).status, 404);
    } finally {
      await h2.stoppen();
    }
  });
});

describe("Admin: Nutzer, Rollen, Sperren, Drossel gegen Postgres", { skip }, () => {
  const DB5 = "kernel_konto5_test";
  const TOKEN = "b".repeat(64);
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const logs: { nachricht: string; daten?: Record<string, unknown> }[] = [];

  before(async () => {
    t = await testDb(DB5, ["konto"]);
    k = await ladeKernel({ manifeste: [], db: t.db, env: { SETUP_TOKEN: TOKEN }, log: (_s, nachricht, daten) => { logs.push({ nachricht, daten }); },
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 } } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const req = (methode: string, pfad: string, body?: unknown, cookie?: string, extra: Record<string, string> = {}) => fetch(url + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const keks = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
  const login = async (email: string, passwort: string) => keks(await req("POST", "/api/konto/anmelden", { email, passwort }));
  let owner = "", ownerId = "", verwalter = "", verwalterId = "", nutzerId = "";

  test("Owner legt Nutzer und Rolle an, vergibt sie mit Grund; ohne konto.admin 403", async () => {
    const s = await req("POST", "/api/konto/setup", { email: "owner@x.at", passwort: "owner-passwort-1" }, undefined, { "x-setup-token": TOKEN });
    owner = keks(s);
    ownerId = (await s.json()).nutzer.id;
    for (const [email, pw] of [["verwalter@x.at", "verwalter-passwort-1"], ["nutzer@x.at", "nutzer-passwort-1"]] as const) {
      const r = await req("POST", "/api/konto/admin/nutzer", { email, passwort: pw }, owner);
      assert.equal(r.status, 201);
      if (email.startsWith("verwalter")) verwalterId = (await r.json()).id; else nutzerId = (await r.json()).id;
    }
    assert.equal((await req("POST", "/api/konto/admin/nutzer", { email: "nutzer@x.at", passwort: "nutzer-passwort-1" }, owner)).status, 400);
    assert.equal((await req("PUT", "/api/konto/admin/rollen/verwalter", { rechte: ["konto.admin", "gibt.esnicht"] }, owner)).status, 400);
    assert.equal((await req("PUT", "/api/konto/admin/rollen/verwalter", { rechte: ["konto.admin"] }, owner)).status, 204);
    assert.equal((await req("PUT", "/api/konto/admin/rollen/owner", { rechte: [] }, owner)).status, 403);
    verwalter = await login("verwalter@x.at", "verwalter-passwort-1");
    assert.equal((await req("GET", "/api/konto/admin/nutzer", undefined, verwalter)).status, 403);
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${verwalterId}/rollen`, { rollen: ["verwalter"] }, owner)).status, 400, "ohne Grund");
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${verwalterId}/rollen`, { rollen: ["verwalter"], grund: "macht die Verwaltung" }, owner)).status, 204);
    const liste = await (await req("GET", "/api/konto/admin/nutzer?suche=X.AT", undefined, verwalter)).json();
    assert.deepEqual(liste.map((n: { email: string; rollen: string[] }) => [n.email, n.rollen]),
      [["nutzer@x.at", []], ["owner@x.at", ["owner"]], ["verwalter@x.at", ["verwalter"]]]);
    assert.ok(logs.some((l) => l.nachricht === "konto.admin: rollen_geaendert" && l.daten?.grund === "macht die Verwaltung"));
  });

  test("Aussperr-Schutz: owner nur durch Owner, letzter Owner bleibt, Owner und sich selbst nicht sperren", async () => {
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${verwalterId}/rollen`, { rollen: ["owner", "verwalter"], grund: "will mehr" }, verwalter)).status, 403);
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${ownerId}/rollen`, { rollen: [], grund: "weg damit" }, verwalter)).status, 403);
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${ownerId}/rollen`, { rollen: [], grund: "weg damit" }, owner)).status, 403);
    assert.equal((await req("POST", `/api/konto/admin/nutzer/${ownerId}/sperren`, { grund: "versuch" }, verwalter)).status, 403);
    assert.equal((await req("POST", `/api/konto/admin/nutzer/${verwalterId}/sperren`, { grund: "versuch" }, verwalter)).status, 403);
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${nutzerId}/rollen`, { rollen: ["gibt-es-nicht"], grund: "test" }, owner)).status, 400);
    // Owner darf einen zweiten Owner machen; dann darf der erste die Rolle abgeben.
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${verwalterId}/rollen`, { rollen: ["owner", "verwalter"], grund: "Vertretung" }, owner)).status, 204);
    assert.equal((await req("PUT", `/api/konto/admin/nutzer/${verwalterId}/rollen`, { rollen: ["verwalter"], grund: "Vertretung vorbei" }, owner)).status, 204);
  });

  test("Sperren meldet sofort ab und verhindert Login; Entsperren gibt ihn frei", async () => {
    const n = await login("nutzer@x.at", "nutzer-passwort-1");
    assert.equal((await req("GET", "/api/konto/ich", undefined, n)).status, 200);
    assert.equal((await req("POST", `/api/konto/admin/nutzer/${nutzerId}/sperren`, { grund: "Spam" }, verwalter)).status, 204);
    assert.equal((await req("GET", "/api/konto/ich", undefined, n)).status, 401);
    const r = await req("POST", "/api/konto/anmelden", { email: "nutzer@x.at", passwort: "nutzer-passwort-1" });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).fehler.nachricht, "E-Mail oder Passwort stimmt nicht");
    assert.equal((await req("POST", `/api/konto/admin/nutzer/${nutzerId}/entsperren`, { grund: "Einspruch ok" }, verwalter)).status, 204);
    assert.equal((await req("POST", "/api/konto/anmelden", { email: "nutzer@x.at", passwort: "nutzer-passwort-1" })).status, 200);
  });

  test("Rolle löschen nimmt sie allen weg; owner bleibt", async () => {
    assert.equal((await req("DELETE", "/api/konto/admin/rollen/owner", undefined, owner)).status, 403);
    assert.equal((await req("DELETE", "/api/konto/admin/rollen/verwalter", undefined, owner)).status, 204);
    assert.equal((await req("GET", "/api/konto/admin/nutzer", undefined, verwalter)).status, 403);
  });

  test("Audit (k07): Eingriffe mit Grund und Akteur in kernel.audit, UPDATE/DELETE/TRUNCATE schlagen fehl", async () => {
    const zeilen = (await admin("SELECT modul, akteur, aktion, ziel, grund, details FROM kernel.audit ORDER BY id", DB5)).rows;
    const aktionen = zeilen.map((z) => z.aktion);
    for (const a of ["owner_eingerichtet", "nutzer_angelegt", "rolle_gesetzt", "rollen_geaendert", "gesperrt", "entsperrt", "rolle_geloescht"]) {
      assert.ok(aktionen.includes(a), `fehlt: ${a}`);
    }
    assert.ok(zeilen.every((z) => z.modul === "konto"));
    const sperre = zeilen.find((z) => z.aktion === "gesperrt")!;
    assert.deepEqual([sperre.ziel, sperre.grund, sperre.akteur], [nutzerId, "Spam", verwalterId]);
    const rollen = zeilen.find((z) => z.aktion === "rollen_geaendert" && z.grund === "macht die Verwaltung")!;
    assert.deepEqual(rollen.details, { alt: [], neu: ["verwalter"] });
    // Abgelehnte Eingriffe hinterlassen nichts (gleiche Transaktion).
    assert.equal(zeilen.filter((z) => z.grund === "weg damit" || z.grund === "versuch").length, 0);
    for (const sql of ["UPDATE kernel.audit SET grund = 'x'", "DELETE FROM kernel.audit", "TRUNCATE kernel.audit"]) {
      await assert.rejects(admin(sql, DB5), /append-only/, sql);
    }
    // Modul-Rolle: kein direktes INSERT, nur über kernel.audit_log(); modul setzt die DB, nicht der Aufrufer.
    const ctx = k.module.find((m) => m.manifest.name === "konto")!.kontext;
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("INSERT INTO kernel.audit (modul, aktion) VALUES ('dsgvo', 'faelschung')")), (e: any) => e.code === "42501");
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("SELECT * FROM kernel.audit")), (e: any) => e.code === "42501");
    await assert.rejects(ctx.db!.tx(null, (c) => ctx.audit.log(c, { aktion: "Böse Aktion" })), /check/);
    await ctx.db!.tx(null, (c) => ctx.audit.log(c, { aktion: "system_test" }));
    const z = (await admin("SELECT modul, akteur, details FROM kernel.audit WHERE aktion = 'system_test'", DB5)).rows[0];
    assert.deepEqual([z.modul, z.akteur, z.details], ["konto", null, {}]);
  });

  test("Audit-Ansicht (k07/2): GET /api/kernel/audit nur mit kernel.admin, Filter und Blättern", async () => {
    const hole = async (q: string, wer = owner) => req("GET", `/api/kernel/audit${q}`, undefined, wer);
    assert.equal((await hole("", verwalter)).status, 403);
    assert.equal((await req("GET", "/api/kernel/audit")).status, 401);
    const alle = await (await hole("")).json();
    assert.ok(alle.eintraege.length >= 7);
    assert.ok(alle.eintraege.every((e: any, i: number, a: any[]) => i === 0 || a[i - 1].id > e.id), "neueste zuerst");
    const sperre = await (await hole(`?aktion=gesperrt&ziel=${nutzerId}&modul=konto`)).json();
    assert.equal(sperre.eintraege.length, 1);
    assert.deepEqual([sperre.eintraege[0].grund, sperre.eintraege[0].akteur], ["Spam", verwalterId]);
    assert.match(sperre.eintraege[0].zeit, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal((await (await hole(`?akteur=${verwalterId}`)).json()).eintraege.every((e: any) => e.akteur === verwalterId), true);
    assert.equal((await (await hole("?von=2099-01-01T00:00:00Z")).json()).eintraege.length, 0);
    assert.equal((await (await hole("?bis=2000-01-01T00:00:00Z")).json()).eintraege.length, 0);
    // Blättern: 2er-Seiten ergeben zusammen dieselbe Liste
    const ids: number[] = [];
    let vor = "";
    for (;;) {
      const s = await (await hole(`?limit=2${vor}`)).json();
      ids.push(...s.eintraege.map((e: any) => e.id));
      if (s.weiter === null) break;
      vor = `&vor=${s.weiter}`;
    }
    assert.deepEqual(ids, alle.eintraege.map((e: any) => e.id));
    for (const q of ["?limit=0", "?limit=201", "?akteur=kein-uuid", "?aktion=Gross", "?von=gestern", "?unbekannt=1", "?modul=x;drop"]) {
      assert.equal((await hole(q)).status, 400, q);
    }
  });

  test("Login-Drossel: nach max Versuchen 429 mit Retry-After", async () => {
    const k2 = await ladeKernel({ manifeste: [], tenant: { module: { konto: { anmeldungenProViertelstunde: 3 } } }, log: () => {} });
    const h2 = erstelleHost({ router: k2.router, log: () => {} });
    const u2 = `http://127.0.0.1:${(await h2.starten(0)).port}/api/konto/anmelden`;
    try {
      const status: number[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await fetch(u2, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.at", passwort: "x" }) });
        status.push(r.status);
        if (r.status === 429) assert.ok(Number(r.headers.get("retry-after")) > 0);
      }
      assert.deepEqual(status.slice(3), [429]);
    } finally {
      await h2.stoppen();
    }
  });
});

describe("Standardrollen bei Registrierung (U-s4)", { skip }, () => {
  const DB2 = "kernel_konto_standardrollen";
  test("bekannte Rolle wird vergeben, unbekannte → Warnung und keine Rolle; ohne Feld wie bisher", async () => {
    const t2 = await testDb(DB2, ["konto"]);
    const warnungen: string[] = [];
    const starte = async (konto: Record<string, unknown>) => {
      const k2 = await ladeKernel({
        manifeste: [], db: t2.db, log: (s, n, d) => { if (s === "warn") warnungen.push(`${n} ${JSON.stringify(d ?? {})}`); },
        tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000, ...konto } } },
      });
      const h = erstelleHost({ router: k2.router, log: () => {} });
      const u = `http://127.0.0.1:${(await h.starten(0)).port}`;
      const reg = (email: string) => fetch(`${u}/api/konto/registrieren`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, passwort: "langes-passwort-1" }),
      });
      return { reg, ende: async () => { await h.stoppen(); await k2.stoppen(); } };
    };
    try {
      const a = await starte({ standardRollen: ["mitglied", "gibtsnicht"] });
      await admin("INSERT INTO konto.rollen (name, rechte) VALUES ('mitglied', '{}')", DB2);
      assert.equal((await a.reg("neu@example.at")).status, 202);
      await a.ende();
      const r = await admin("SELECT nr.rolle FROM konto.nutzer n LEFT JOIN konto.nutzer_rollen nr ON nr.nutzer_id = n.id WHERE n.email = 'neu@example.at'", DB2);
      assert.deepEqual(r.rows.map((x) => x.rolle), ["mitglied"]);
      assert.ok(warnungen.some((w) => w.includes("Standardrolle unbekannt") && w.includes("gibtsnicht")));
      const b = await starte({});
      assert.equal((await b.reg("ohne@example.at")).status, 202);
      await b.ende();
      const o = await admin("SELECT count(*)::int AS n FROM konto.nutzer_rollen nr JOIN konto.nutzer n ON n.id = nr.nutzer_id WHERE n.email = 'ohne@example.at'", DB2);
      assert.equal(o.rows[0].n, 0);
    } finally { await t2.abraeumen(); }
  });
});
