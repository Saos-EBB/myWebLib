import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { erstelleHost } from "./host";
import { Fehlerbremse } from "./lastschutz";
import { Router } from "./router";

describe("Lastschutz (k13)", () => {
  test("Schott voll → sofort 503 mit Retry-After, andere Klasse läuft weiter, danach wieder frei", async () => {
    const offen: (() => void)[] = [];
    const router = new Router()
      .add({ methode: "GET", pfad: "/export", oeffentlich: true, klasse: "export", handler: () => new Promise((ok) => offen.push(() => ok({ ok: 1 }))) })
      .add({ methode: "GET", pfad: "/a", oeffentlich: true, handler: () => ({ a: 1 }) });
    const host = erstelleHost({ router, log: () => {}, lastschutz: { schotten: { export: 2 } } });
    const { port } = await host.starten(0);
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;
    try {
      const laufend = [fetch(url("/export")), fetch(url("/export"))];
      while (offen.length < 2) await new Promise((r) => setTimeout(r, 5));
      const voll = await fetch(url("/export"));
      assert.equal(voll.status, 503);
      assert.equal(voll.headers.get("retry-after"), "1");
      assert.equal((await voll.json()).fehler.code, "ueberlastet");
      assert.equal((await fetch(url("/a"))).status, 200);
      offen.splice(0).forEach((f) => f());
      for (const r of await Promise.all(laufend)) assert.equal(r.status, 200);
      const wieder = fetch(url("/export"));
      while (offen.length < 1) await new Promise((r) => setTimeout(r, 5));
      offen[0]!();
      assert.equal((await wieder).status, 200);
    } finally {
      await host.stoppen();
    }
  });

  test("blockierte Event-Loop → nächste Anfrage 503 statt Warten, danach wieder 200", async () => {
    const router = new Router()
      .add({ methode: "GET", pfad: "/blockiere", oeffentlich: true, handler: () => { const ende = performance.now() + 700; while (performance.now() < ende); return {}; } })
      .add({ methode: "GET", pfad: "/a", oeffentlich: true, handler: () => ({}) });
    const host = erstelleHost({ router, log: () => {}, lastschutz: { maxLagMs: 200, messIntervallMs: 50 } });
    const { port } = await host.starten(0);
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;
    try {
      const block = fetch(url("/blockiere"));
      await new Promise((r) => setTimeout(r, 30));
      const danach = await fetch(url("/a"));
      assert.equal((await block).status, 200);
      assert.equal(danach.status, 503);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal((await fetch(url("/a"))).status, 200);
    } finally {
      await host.stoppen();
    }
  });

  test("Klasse ohne Schott → Fehler beim Erstellen, ungültiger Klassenname beim Registrieren", () => {
    const router = new Router().add({ methode: "GET", pfad: "/x", oeffentlich: true, klasse: "webhook", handler: () => 1 });
    assert.throws(() => erstelleHost({ router, log: () => {} }), /Klasse 'webhook' hat kein Schott/);
    assert.throws(() => new Router().add({ methode: "GET", pfad: "/y", oeffentlich: true, klasse: "A B", handler: () => 1 }), /Klasse nur/);
  });
});

describe("Fehlerbremse (k13)", () => {
  test("öffnet nach Schwelle, wirft sofort 503, Probe nach Pause schließt oder öffnet wieder", async () => {
    let t = 0;
    let aufrufe = 0;
    const b = new Fehlerbremse("smtp", { schwelle: 3, pauseMs: 1000, jetzt: () => t });
    const kaputt = () => { aufrufe++; return Promise.reject(new Error("timeout")); };
    const gut = () => { aufrufe++; return Promise.resolve("ok"); };
    for (let i = 0; i < 3; i++) await assert.rejects(b.aufruf(kaputt), /timeout/);
    assert.equal(b.zustand, "offen");
    await assert.rejects(b.aufruf(gut), (e: any) => e.code === "ueberlastet" && /smtp/.test(e.message));
    assert.equal(aufrufe, 3);
    t = 1000;
    assert.equal(b.zustand, "probe");
    await assert.rejects(b.aufruf(kaputt), /timeout/);
    assert.equal(b.zustand, "offen");
    t = 2000;
    assert.equal(await b.aufruf(gut), "ok");
    assert.equal(b.zustand, "geschlossen");
  });

  test("während der Probe bleibt sie für andere offen", async () => {
    let t = 0;
    const b = new Fehlerbremse("x", { schwelle: 1, pauseMs: 10, jetzt: () => t });
    await assert.rejects(b.aufruf(() => Promise.reject(new Error("f"))));
    t = 10;
    let fertig: (v: string) => void = () => {};
    const probe = b.aufruf(() => new Promise<string>((ok) => { fertig = ok; }));
    await assert.rejects(b.aufruf(() => Promise.resolve("zweiter")), /nicht erreichbar/);
    fertig("ok");
    assert.equal(await probe, "ok");
  });
});
