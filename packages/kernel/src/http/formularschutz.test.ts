import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { z } from "zod";
import { ladeKernel, KernelStartFehler } from "../kernel";
import type { ModulManifest } from "../manifest";
import { erstelleHost } from "./host";
import { Altcha, Ratenbremse, type AltchaAufgabe } from "./formularschutz";
import { Router } from "./router";

const SCHLUESSEL = "k".repeat(40);

/** Löst wie das Widget: Zahl suchen, bis SHA-256(salt + zahl) = challenge. */
function loese(a: AltchaAufgabe, zahl?: number): string {
  let n = zahl ?? 0;
  if (zahl === undefined) while (createHash("sha256").update(a.salt + n).digest("hex") !== a.challenge) n++;
  return Buffer.from(JSON.stringify({ algorithm: a.algorithm, challenge: a.challenge, number: n, salt: a.salt, signature: a.signature })).toString("base64");
}

describe("Altcha (k13)", () => {
  test("gültige Lösung einmal, zweites Mal nicht; falsche Zahl, fremder Schlüssel, Müll, abgelaufen → false", () => {
    let t = 1_000_000_000_000;
    const a = new Altcha({ schluessel: SCHLUESSEL, maxZahl: 2000, jetzt: () => t });
    const auf = a.aufgabe();
    assert.equal(auf.maxnumber, 2000);
    const l = loese(auf);
    assert.equal(a.pruefe(l), true);
    assert.equal(a.pruefe(l), false, "Wiederholung");

    const zwei = a.aufgabe();
    const richtig = JSON.parse(Buffer.from(loese(zwei), "base64").toString()).number as number;
    assert.equal(a.pruefe(loese(zwei, (richtig + 1) % 2001)), false, "falsche Zahl");
    assert.equal(new Altcha({ schluessel: "x".repeat(40), maxZahl: 2000, jetzt: () => t }).pruefe(loese(zwei)), false, "fremder Schlüssel");
    for (const m of [undefined, "", "%%%", Buffer.from("null").toString("base64"), Buffer.from('{"algorithm":"SHA-1"}').toString("base64"), "A".repeat(3000)]) {
      assert.equal(a.pruefe(m), false, String(m).slice(0, 10));
    }
    t += 601_000;
    assert.equal(a.pruefe(loese(zwei)), false, "abgelaufen");
    assert.throws(() => new Altcha({ schluessel: "kurz" }), /32 Zeichen/);
  });
});

describe("Ratenbremse (k13)", () => {
  test("max je Fenster, danach Wartezeit, neues Fenster wieder frei, Schlüssel getrennt", () => {
    let t = 0;
    const b = new Ratenbremse(() => t);
    const r = { max: 2, fensterSek: 60 };
    assert.deepEqual([b.zaehle("a", r), b.zaehle("a", r), b.zaehle("a", r), b.zaehle("b", r)], [0, 0, 60, 0]);
    t = 30_000;
    assert.equal(b.zaehle("a", r), 30);
    t = 60_000;
    assert.equal(b.zaehle("a", r), 0);
  });
});

describe("Formular über Host und Kernel (k13)", () => {
  const kontakt: ModulManifest<any> = {
    name: "kontakt", version: "0.1.0", zweck: "Kontaktformular.", braucht: [], rechte: [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    routen: () => [{ methode: "POST", pfad: "/api/kontakt/senden", oeffentlich: true, altcha: true, rate: { max: 3, fensterSek: 60 }, body: z.object({ text: z.string() }), handler: () => ({ ok: true }) }],
  };

  test("Aufgabe holen, lösen, senden: 200; Wiederholung und ohne Lösung 400; nach 3 Versuchen 429", async () => {
    const k = await ladeKernel({ manifeste: [kontakt], tenant: { module: { kontakt: {} } }, env: { KERNEL_ALTCHA_SCHLUESSEL: SCHLUESSEL }, log: () => {} });
    const host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: (r) => k.authentifiziere(r) });
    const { port } = await host.starten(0);
    const senden = (altcha?: string, xff?: string) => fetch(`http://127.0.0.1:${port}/api/kontakt/senden`, {
      method: "POST", body: '{"text":"hallo"}',
      headers: { "content-type": "application/json", ...(altcha ? { "x-altcha": altcha } : {}), ...(xff ? { "x-forwarded-for": xff } : {}) },
    });
    try {
      const auf = await (await fetch(`http://127.0.0.1:${port}/api/kernel/altcha`)).json() as AltchaAufgabe;
      const l = loese(auf);
      assert.equal((await senden(l)).status, 200);
      const nochmal = await senden(l);
      assert.equal(nochmal.status, 400);
      assert.equal((await nochmal.json()).fehler.code, "altcha");
      assert.equal((await senden()).status, 400);
      const viel = await senden();
      assert.equal(viel.status, 429);
      assert.equal(viel.headers.get("retry-after"), "60");
      // Hinter Caddy zählt der letzte X-Forwarded-For-Eintrag; ein gefälschter erster hilft nicht.
      assert.equal((await senden(undefined, "1.1.1.1")).status, 400);
      for (let i = 0; i < 2; i++) await senden(undefined, `9.9.9.${i}, 1.1.1.1`);
      assert.equal((await senden(undefined, "8.8.8.8, 1.1.1.1")).status, 429);
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });

  test("Route mit altcha ohne Schlüssel startet nicht, Host ohne Altcha auch nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [kontakt], tenant: { module: { kontakt: {} } }, env: {}, log: () => {} }),
      (e: unknown) => e instanceof KernelStartFehler && /KERNEL_ALTCHA_SCHLUESSEL fehlt, gebraucht von POST \/api\/kontakt\/senden/.test(e.message));
    const router = new Router().add({ methode: "POST", pfad: "/f", oeffentlich: true, altcha: true, handler: () => 1 });
    assert.throws(() => erstelleHost({ router, log: () => {} }), /verlangt Altcha/);
    assert.throws(() => new Router().add({ methode: "GET", pfad: "/g", oeffentlich: true, rate: { max: 0, fensterSek: 1 }, handler: () => 1 }), /rate braucht/);
  });
});
