import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";
import { Altcha, erstelleHost, ladeKernel, type ModulManifest } from "@mylib/kernel";
import { AltchaFehler, altchaNutzlast, holeAltcha, loeseAufgabe } from "./altcha.js";
import type { Api } from "./api.js";

const SCHLUESSEL = "k".repeat(40);

describe("Altcha-Löser (u01 Schritt 5)", () => {
  test("löst eine Aufgabe des echten Kernels: Nutzlast wird einmal angenommen, zweimal nicht", async () => {
    const a = new Altcha({ schluessel: SCHLUESSEL, maxZahl: 3000 });
    const nutzlast = await loeseAufgabe(a.aufgabe(), { stueck: 200 });
    assert.equal(a.pruefe(nutzlast), true);
    assert.equal(a.pruefe(nutzlast), false, "jede Lösung gilt einmal");
  });

  test("über HTTP: Header X-Altcha am Formular, ohne ihn 400", async () => {
    const formular: ModulManifest<any> = {
      name: "kontakt", version: "0.1.0", zweck: "Kontaktformular.", braucht: [], rechte: [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
      routen: () => [{ methode: "POST", pfad: "/api/kontakt/senden", oeffentlich: true, altcha: true, rate: { max: 20, fensterSek: 60 }, body: z.object({ text: z.string() }), handler: () => ({ ok: true }) }],
    };
    const k = await ladeKernel({ manifeste: [formular], tenant: { module: { kontakt: {} } }, env: { KERNEL_ALTCHA_SCHLUESSEL: SCHLUESSEL }, log: () => {} });
    const host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: (r) => k.authentifiziere(r) });
    const { port } = await host.starten(0);
    const basis = `http://127.0.0.1:${port}`;
    const senden = (altcha?: string) => fetch(`${basis}/api/kontakt/senden`, { method: "POST", body: '{"text":"hi"}', headers: { "content-type": "application/json", ...(altcha ? { "x-altcha": altcha } : {}) } });
    try {
      // Der Löser holt relativ (`/api/kernel/altcha`): der Abruf setzt die Basis davor.
      const nutzlast = await holeAltcha({ abruf: (u, i) => fetch(basis + String(u), i) });
      assert.equal((await senden(nutzlast)).status, 200);
      assert.equal((await senden()).status, 400);
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });

  test("Fehler ohne Interna: unlösbare Aufgabe, nicht erreichbar, kaputte Antwort", async () => {
    await assert.rejects(loeseAufgabe({ algorithm: "SHA-256", challenge: "0".repeat(64), maxnumber: 50, salt: "s", signature: "x" }, { stueck: 10 }), AltchaFehler);
    await assert.rejects(loeseAufgabe({ algorithm: "SHA-256", challenge: "x", maxnumber: 99_999_999, salt: "s", signature: "x" }), /nicht lösbar/);
    await assert.rejects(holeAltcha({ abruf: () => Promise.reject(new Error("geheimer Host db.intern")) }), (e: Error) => e instanceof AltchaFehler && !/geheim|intern/.test(e.message));
    await assert.rejects(holeAltcha({ abruf: async () => new Response("{}", { status: 404 }) }), /nicht verfügbar/);
    await assert.rejects(holeAltcha({ abruf: async () => new Response('{"x":1}') }), /unlesbar/);
  });

  test("Abbruch per Signal", async () => {
    const ab = new AbortController();
    ab.abort();
    await assert.rejects(loeseAufgabe({ algorithm: "SHA-256", challenge: "0".repeat(64), maxnumber: 5000, salt: "s", signature: "x" }, { signal: ab.signal }), /abgebrochen/);
  });

  test("altchaNutzlast holt die Aufgabe über die API; kaputte Aufgabe → Fehler (U-s4)", async () => {
    const k = new Altcha({ schluessel: "y".repeat(40), maxZahl: 500 });
    const api = (async (pfad: string) => { assert.equal(pfad, "/api/kernel/altcha"); return k.aufgabe(); }) as unknown as Api;
    assert.equal(k.pruefe(await altchaNutzlast(api)), true);
    const kaputt = (async () => ({ algorithm: "SHA-256", challenge: "00", maxnumber: 5, salt: "s", signature: "x" })) as unknown as Api;
    await assert.rejects(altchaNutzlast(kaputt), (e: Error) => e instanceof AltchaFehler && /nicht gelöst/.test(e.message));
  });
});
