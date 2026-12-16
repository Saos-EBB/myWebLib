import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { entscheide, hatEinwilligung, hatEntschieden, PRAEFIX, stand } from "./consent";

class Speicher {
  readonly m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe("web-kit: Consent", () => {
  test("anonym: nur im Browser, kein Aufruf ans Backend; gleicher Schlüssel wie webLab askBeforeLoad", async () => {
    const speicher = new Speicher();
    const aufrufe: unknown[] = [];
    const f = (async (...a: unknown[]) => { aufrufe.push(a); return new Response(null, { status: 200 }); }) as typeof fetch;
    assert.equal(await entscheide("video", "1", true, { speicher, fetch: f, angemeldet: false }), false);
    assert.deepEqual([...speicher.m], [[`${PRAEFIX}video-consent`, "1"]]);
    assert.equal(hatEinwilligung("video", { speicher }), true);
    assert.deepEqual(aufrufe, []);
    await entscheide("video", "1", false, { speicher, fetch: f, angemeldet: false });
    assert.equal(hatEinwilligung("video", { speicher }), false);
  });

  test("angemeldet: zusätzlich POST /api/dsgvo/einwilligungen mit Zweck, Version, Entscheidung", async () => {
    const speicher = new Speicher();
    const aufrufe: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { aufrufe.push({ url, init }); return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
    assert.equal(await entscheide("karte", "2026-12", true, { speicher, fetch: f, angemeldet: true }), true);
    assert.equal(aufrufe.length, 1);
    assert.equal(aufrufe[0]!.url, "/api/dsgvo/einwilligungen");
    assert.equal(aufrufe[0]!.init.method, "POST");
    assert.deepEqual(JSON.parse(aufrufe[0]!.init.body as string), { zweck: "karte", version: "2026-12", erteilt: true });
    assert.equal(hatEinwilligung("karte", { speicher }), true);
  });

  test("Backend-Fehler oder Netz weg: Browser-Entscheidung bleibt, Ergebnis false; Speicher gesperrt wirft nicht", async () => {
    const speicher = new Speicher();
    const kaputt = (async () => new Response(null, { status: 500 })) as typeof fetch;
    const weg = (async () => { throw new TypeError("offline"); }) as typeof fetch;
    assert.equal(await entscheide("video", "1", true, { speicher, fetch: kaputt, angemeldet: true }), false);
    assert.equal(await entscheide("video", "1", true, { speicher, fetch: weg, angemeldet: true }), false);
    assert.equal(hatEinwilligung("video", { speicher }), true);
    const gesperrt = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); }, removeItem: () => {} };
    assert.equal(await entscheide("video", "1", true, { speicher: gesperrt, angemeldet: false }), false);
    assert.equal(hatEinwilligung("video", { speicher: gesperrt }), false);
    await assert.rejects(entscheide("Video!", "1", true, { speicher, angemeldet: false }), /ungültig/);
  });

  test("abgelehnt wird als 0 gemerkt: entschieden, aber keine Einwilligung; Widerruf überschreibt", async () => {
    const speicher = new Speicher();
    assert.equal(hatEntschieden("video", { speicher }), false);
    assert.equal(stand("video", { speicher }), "offen");
    await entscheide("video", "1", false, { speicher, angemeldet: false });
    assert.equal(speicher.m.get(`${PRAEFIX}video-consent`), "0");
    assert.equal(hatEntschieden("video", { speicher }), true);
    assert.equal(hatEinwilligung("video", { speicher }), false);
    assert.equal(stand("video", { speicher }), "nein");
    await entscheide("video", "1", true, { speicher, angemeldet: false });
    assert.equal(stand("video", { speicher }), "ja");
    await entscheide("video", "1", false, { speicher, angemeldet: false });
    assert.equal(stand("video", { speicher }), "nein");
  });

  test("webLab-Schlüssel: ein von askBeforeLoad gesetztes \"1\" gilt, ein fehlender Schlüssel ist offen; gesperrter Speicher ist offen", () => {
    const speicher = new Speicher();
    speicher.setItem("mylib-karte-consent", "1");
    assert.equal(stand("karte", { speicher }), "ja");
    assert.equal(stand("video", { speicher }), "offen");
    const gesperrt = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => {}, removeItem: () => {} };
    assert.equal(hatEntschieden("video", { speicher: gesperrt }), false);
    assert.equal(stand("video", { speicher: gesperrt }), "offen");
  });
});
