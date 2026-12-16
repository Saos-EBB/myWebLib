import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import webKit from "../src/index";
import { entscheide } from "./consent";

/** Abnahme: „Consent-Entscheidung landet im Kernel-Einwilligungs-Log“ (Kernel mit konto, dsgvo, web-kit über HTTP). */
describe("web-kit: Consent landet im Kernel-Log", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "modul_web_kit_consent_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";
  const speicher = () => { const m = new Map<string, string>(); return { getItem: (x: string) => m.get(x) ?? null, setItem: (x: string, v: string) => void m.set(x, v), removeItem: (x: string) => void m.delete(x) }; };

  before(async () => {
    t = await testDb(DB, ["konto", "dsgvo", "web_kit"]);
    k = await ladeKernel({
      manifeste: [webKit], log: () => {}, db: t.db, queue: false,
      tenant: { module: { "web-kit": {}, konto: { registrierung: true, hibp: false, cookieUnsicher: true } } },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const json = { "content-type": "application/json" };
    const konto = { email: "gast@example.at", passwort: "consent-passwort-1" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: json, body: JSON.stringify(konto) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify(konto) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  /** fetch wie im Browser: relative URL gegen den Host, Cookie der Sitzung. */
  const mitCookie = ((u: string, init?: RequestInit) => fetch(`${url}${u}`, { ...init, headers: { ...(init?.headers as Record<string, string>), cookie } })) as unknown as typeof fetch;
  const stand = async () => (await (await fetch(`${url}/api/dsgvo/einwilligungen`, { headers: { cookie } })).json()) as { zweck: string; version: string; erteilt: boolean }[];
  const zeilen = async () => (await admin("SELECT zweck, erteilt FROM dsgvo.einwilligungen ORDER BY id", DB)).rows;

  test("angemeldet: Entscheidung steht im Log, Widerruf ist eine neue Zeile erteilt:false", async () => {
    assert.equal(await entscheide("video", "1", true, { speicher: speicher(), fetch: mitCookie, angemeldet: true }), true);
    assert.deepEqual((await stand()).map((e) => [e.zweck, e.version, e.erteilt]), [["video", "1", true]]);
    assert.equal(await entscheide("video", "1", false, { speicher: speicher(), fetch: mitCookie, angemeldet: true }), true);
    assert.deepEqual(await zeilen(), [{ zweck: "video", erteilt: true }, { zweck: "video", erteilt: false }]);
    assert.equal((await stand())[0]!.erteilt, false);
  });

  test("Gast (angemeldet:false): kein Aufruf, keine Zeile; angemeldet ohne Sitzung: 401, Ergebnis false, nichts gespeichert", async () => {
    const vorher = (await zeilen()).length;
    let aufrufe = 0;
    const zaehlend = ((u: string, i?: RequestInit) => { aufrufe++; return mitCookie(u, i); }) as unknown as typeof fetch;
    assert.equal(await entscheide("karte", "1", true, { speicher: speicher(), fetch: zaehlend, angemeldet: false }), false);
    assert.equal(aufrufe, 0);
    const ohne = ((u: string, i?: RequestInit) => fetch(`${url}${u}`, i)) as unknown as typeof fetch;
    assert.equal(await entscheide("karte", "1", true, { speicher: speicher(), fetch: ohne, angemeldet: true }), false);
    assert.equal((await zeilen()).length, vorher);
  });
});
