// U-s3b: Config `fristAb` (Bezugspunkt der Reklamationsfrist). Allgemein, kein Kundenbezug. Tage sind Testwerte.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import reklamation, { ReklamationConfig } from "./index";

const DB = "reklamation_frist_test";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TAG = 86_400_000;
const vor = (tage: number) => new Date(Date.now() - tage * TAG).toISOString();

describe("Config fristAb", () => {
  test("nur versand oder versand_sonst_zahlung; ohne Angabe bleibt die Ausgabe wie bisher", () => {
    assert.ok(!("fristAb" in ReklamationConfig.parse({})));
    for (const ok of ["versand", "versand_sonst_zahlung"]) assert.ok(ReklamationConfig.safeParse({ fristTage: 30, fristAb: ok }).success, ok);
    for (const falsch of ["zustellung", "", 1, null]) assert.ok(!ReklamationConfig.safeParse({ fristAb: falsch }).success, String(falsch));
  });
});

interface Best { id: string; nutzerId: string | null; status: string; waehrung: string; gesamtCent: number; erstattetCent: number; bezahltAm: string | null; versendetAm: string | null; name: string; email: string; zahlungReferenz: string }
const BESTELLUNGEN = new Map<string, Best>();
const TOKEN = new Map<string, string>();
let zaehler = 0;
function bestellung(o: Partial<Best> = {}) {
  const id = U(20_000 + ++zaehler);
  const token = `tok-${id}`;
  BESTELLUNGEN.set(id, { id, nutzerId: null, status: "bezahlt", waehrung: "EUR", gesamtCent: 5000, erstattetCent: 0, bezahltAm: vor(1), versendetAm: null, name: "Rita Rekl", email: "rita@example.at", zahlungReferenz: `bestellung:${id}`, ...o });
  TOKEN.set(token, id);
  return { id, token };
}
const leer = { version: "0.1.0", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} } as const;
const fakeBestellung = defineModul({
  ...leer, name: "bestellung", zweck: "Test-Anbieter von fuer_reklamation.",
  ports: { fuer_reklamation: {
    ein: z.object({ token: z.string().min(1).max(200) }).strict().or(z.object({ id: z.uuid() }).strict()), aus: z.any(),
    fn: (ein: { token?: string; id?: string }) => ({ bestellung: BESTELLUNGEN.get(ein.token !== undefined ? TOKEN.get(ein.token) ?? "" : ein.id ?? "") ?? null }),
  } },
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
describe("fristAb gegen Postgres", { skip }, () => {
  let t: TestDb; let kV: Kernel; let kS: Kernel; let hV: Host; let hS: Host; let urlV = ""; let urlS = "";
  before(async () => {
    t = await testDb(DB, ["bestellung", "reklamation"], { fakes: ["bestellung"] });
    const lade = (cfg: unknown) => ladeKernel({ manifeste: [fakeBestellung, reklamation], tenant: { module: { bestellung: {}, reklamation: { rate: { schreibenMax: 10_000, leseMax: 10_000 }, ...(cfg as object) } } }, db: t.db, queue: false, log: () => {} });
    kV = await lade({ fristTage: 30, fristAb: "versand" });
    kS = await lade({ fristTage: 30 });
    hV = erstelleHost({ router: kV.router, log: () => {}, authentifiziere: (async () => null) as never });
    hS = erstelleHost({ router: kS.router, log: () => {}, authentifiziere: (async () => null) as never });
    urlV = `http://127.0.0.1:${(await hV.starten(0)).port}`;
    urlS = `http://127.0.0.1:${(await hS.starten(0)).port}`;
  });
  after(async () => { for (const h of [hV, hS]) await h?.stoppen(); for (const k of [kV, kS]) await k?.stoppen(); await t?.abraeumen(); });

  const post = (basis: string, pfad: string, body: unknown) => fetch(basis + pfad, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const melden = (basis: string, token: string) => post(basis, "/api/reklamation", { token, grund: "beschaedigt", beschreibung: "Die Tasse kam mit einem Sprung an." });

  test("fristAb versand: vor dem Versand kein Fristende, auch nach langer Zahlung; danach versendetAm + fristTage", async () => {
    const lange = bestellung({ bezahltAm: vor(200), versendetAm: null });
    const a = await (await post(urlV, "/api/reklamation/ansehen", { token: lange.token })).json();
    assert.equal(a.fristBis, null);
    assert.equal((await melden(urlV, lange.token)).status, 201, "vor dem Versand möglich");
    const b = bestellung({ status: "versendet", bezahltAm: vor(200), versendetAm: vor(5) });
    const j = await (await post(urlV, "/api/reklamation/ansehen", { token: b.token })).json();
    assert.equal(Math.round((new Date(j.fristBis).getTime() - new Date(BESTELLUNGEN.get(b.id)!.versendetAm!).getTime()) / TAG), 30);
    assert.equal((await melden(urlV, b.token)).status, 201);
    const alt = bestellung({ status: "versendet", bezahltAm: vor(50), versendetAm: vor(31) });
    const r = await melden(urlV, alt.token);
    assert.equal(r.status, 409);
    assert.equal((await r.json()).fehler.details.grund, "frist_abgelaufen");
  });

  test("ohne fristAb: wie bisher ab Versand, sonst ab Zahlung", async () => {
    const lange = bestellung({ bezahltAm: vor(40), versendetAm: null });
    const r = await melden(urlS, lange.token);
    assert.equal(r.status, 409);
    assert.equal((await r.json()).fehler.details.grund, "frist_abgelaufen");
    assert.notEqual((await (await post(urlS, "/api/reklamation/ansehen", { token: bestellung({ bezahltAm: vor(3) }).token })).json()).fristBis, null);
  });

  test("fristTage null bleibt 409 nicht_eingerichtet, auch mit fristAb", async () => {
    const k = await ladeKernel({ manifeste: [fakeBestellung, reklamation], tenant: { module: { bestellung: {}, reklamation: { fristAb: "versand" } } }, db: t.db, queue: false, log: () => {} });
    const h = erstelleHost({ router: k.router, log: () => {}, authentifiziere: (async () => null) as never });
    const url = `http://127.0.0.1:${(await h.starten(0)).port}`;
    const r = await melden(url, bestellung().token);
    assert.equal(r.status, 409);
    assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
    await h.stoppen(); await k.stoppen();
  });
});
