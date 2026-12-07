import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Echtzeit } from "./echtzeit";
import { ladeKernel } from "./kernel";
import { erstelleHost, type Nutzer } from "./http/host";
import { Router } from "./http/router";

/** Liest SSE-Blöcke aus einer fetch-Antwort. */
function leser(r: Response) {
  const rd = r.body!.getReader();
  let rest = "";
  const dec = new TextDecoder();
  return {
    async naechster(ms = 2000): Promise<string> {
      const ende = Date.now() + ms;
      for (;;) {
        const i = rest.indexOf("\n\n");
        if (i >= 0) { const b = rest.slice(0, i); rest = rest.slice(i + 2); return b; }
        if (Date.now() > ende) throw new Error("kein Block");
        const { value, done } = await Promise.race([rd.read(), new Promise<never>((_, n) => setTimeout(() => n(new Error("Timeout")), ende - Date.now()))]);
        if (done) return "<ende>";
        rest += dec.decode(value, { stream: true });
      }
    },
    zu: () => rd.cancel(),
  };
}

async function aufbau(sitzungen: Map<string, Nutzer>, herzschlagMs = 25_000) {
  const auth = async (req: { headers: Record<string, unknown> }) => sitzungen.get(String(req.headers["x-sitzung"])) ?? null;
  const e = new Echtzeit({ authentifiziere: auth as any, log: () => {}, herzschlagMs });
  const host = erstelleHost({ router: new Router().add(e.route()), authentifiziere: auth as any, log: () => {} });
  const { port } = await host.starten(0);
  const verbinde = (sitzung?: string, letzte?: number) => fetch(`http://127.0.0.1:${port}/api/kernel/echtzeit`, {
    headers: { ...(sitzung ? { "x-sitzung": sitzung } : {}), ...(letzte !== undefined ? { "last-event-id": String(letzte) } : {}) },
  });
  return { e, host, verbinde };
}

const warteBis = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f()); };

describe("Echtzeit SSE (k08)", () => {
  test("ohne Sitzung 401; nur der eigene Nutzer bekommt seine Events, Recht-Ziel an alle mit dem Recht", async () => {
    const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set(["shop.admin"]) }], ["b", { id: "bert", rechte: new Set() }]]);
    const { e, host, verbinde } = await aufbau(s);
    try {
      assert.equal((await verbinde()).status, 401);
      const ra = await verbinde("a"), rb = await verbinde("b");
      assert.equal(ra.headers.get("content-type"), "text/event-stream; charset=utf-8");
      assert.equal(ra.headers.get("cache-control"), "no-store");
      const a = leser(ra), b = leser(rb);
      assert.equal(await a.naechster(), "retry: 3000");
      assert.equal(await b.naechster(), "retry: 3000");
      await warteBis(() => e.anzahl === 2);
      e.an({ nutzer: "bert" }, "chat.neu", { text: "nur für bert" });
      e.an({ recht: "shop.admin" }, "shop.alarm", { art: "case_opened", orderId: "o1" });
      e.an({ nutzer: "anna" }, "chat.neu", { text: "für anna\nmit Umbruch" });
      assert.equal(await b.naechster(), 'id: 1\ndata: {"event":"chat.neu","daten":{"text":"nur für bert"}}');
      assert.equal(await a.naechster(), 'id: 2\ndata: {"event":"shop.alarm","daten":{"art":"case_opened","orderId":"o1"}}');
      assert.equal(await a.naechster(), 'id: 3\ndata: {"event":"chat.neu","daten":{"text":"für anna\\nmit Umbruch"}}');
      await assert.rejects(b.naechster(150), /Timeout|kein Block/);
      await a.zu(); await b.zu();
      await warteBis(() => e.anzahl === 0);
    } finally {
      await host.stoppen();
    }
  });

  test("Reconnect mit Last-Event-ID liefert verpasste eigene Events nach, fremde nicht", async () => {
    const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
    const { e, host, verbinde } = await aufbau(s);
    try {
      e.an({ nutzer: "anna" }, "x.eins", 1);
      e.an({ nutzer: "bert" }, "x.fremd", 2);
      e.an({ nutzer: "anna" }, "x.zwei", 3);
      const a = leser(await verbinde("a", 1));
      assert.equal(await a.naechster(), "retry: 3000");
      assert.equal(await a.naechster(), 'id: 3\ndata: {"event":"x.zwei","daten":3}');
      e.an({ nutzer: "anna" }, "x.drei", 4);
      assert.equal(await a.naechster(), 'id: 4\ndata: {"event":"x.drei","daten":4}');
      await a.zu();
      assert.throws(() => e.an({ nutzer: "anna" }, "x.neu\nevent: boese", 1), /Eventname ungültig/);
    } finally {
      await host.stoppen();
    }
  });

  test("Herzschlag prüft die Sitzung: Rechte neu, abgemeldet → Verbindung zu", async () => {
    const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
    const { e, host, verbinde } = await aufbau(s, 40);
    try {
      const a = leser(await verbinde("a"));
      assert.equal(await a.naechster(), "retry: 3000");
      e.an({ recht: "shop.admin" }, "shop.alarm", 1);
      s.set("a", { id: "anna", rechte: new Set(["shop.admin"]) });
      assert.equal(await a.naechster(), ": ping");
      e.an({ recht: "shop.admin" }, "shop.alarm", 2);
      let b = await a.naechster();
      while (b === ": ping") b = await a.naechster();
      assert.equal(b, 'id: 2\ndata: {"event":"shop.alarm","daten":2}');
      s.delete("a");
      for (;;) { const x = await a.naechster(); if (x === "<ende>") break; assert.equal(x, ": ping"); }
      await warteBis(() => e.anzahl === 0);
    } finally {
      await host.stoppen();
    }
  });

  test("Shutdown beendet offene Verbindungen sofort, nicht erst nach der Notbremse", async () => {
    const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
    const { e, host, verbinde } = await aufbau(s);
    const a = leser(await verbinde("a"));
    assert.equal(await a.naechster(), "retry: 3000");
    await warteBis(() => e.anzahl === 1);
    const t = performance.now();
    await host.stoppen();
    assert.ok(performance.now() - t < 1000, `Stopp dauerte ${performance.now() - t} ms`);
    assert.equal(await a.naechster(), "<ende>");
    assert.equal(e.anzahl, 0);
  });
});

describe("Echtzeit im Kernel (k08)", () => {
  test("ladeKernel hängt GET /api/kernel/echtzeit ein; ohne Sitzungs-Cookie 401", async () => {

    const k = await ladeKernel({ manifeste: [], tenant: { module: {} }, log: () => {} });
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: (r) => k.authentifiziere(r) });
    const { port } = await host.starten(0);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/kernel/echtzeit`);
      assert.equal(r.status, 401);
      assert.equal(k.echtzeit.anzahl, 0);
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });
});

describe("ctx.echtzeit (k08)", () => {
  test("Modul sendet über ctx.echtzeit nur mit eigenem Präfix, Event landet im Kanal", async () => {
    const k = await ladeKernel({
      manifeste: [{ name: "shop", version: "0.1.0", zweck: "Shop.", braucht: [], rechte: ["shop.admin"], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} }],
      tenant: { module: { shop: {} } }, log: () => {},
    });
    const ctx = k.module.find((m) => m.manifest.name === "shop")!.kontext;
    const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set(["shop.admin"]) }]]);
    const auth = async (req: { headers: Record<string, unknown> }) => s.get(String(req.headers["x-sitzung"])) ?? null;
    // Kanal des Kernels; die Sitzung kommt hier von außen (ohne DB kein Login über Konto), Herzschlag ist 25 s und läuft im Test nicht.
    const host = erstelleHost({ router: new Router().add(k.router.routen.find((r) => r.pfad === "/api/kernel/echtzeit")!), authentifiziere: auth as any, log: () => {} });
    const { port } = await host.starten(0);
    try {
      const a = leser(await fetch(`http://127.0.0.1:${port}/api/kernel/echtzeit`, { headers: { "x-sitzung": "a" } }));
      assert.equal(await a.naechster(), "retry: 3000");
      await warteBis(() => k.echtzeit.anzahl === 1);
      ctx.echtzeit.an({ recht: "shop.admin" }, "shop.alarm", { art: "dispute" });
      assert.equal(await a.naechster(), 'id: 1\ndata: {"event":"shop.alarm","daten":{"art":"dispute"}}');
      assert.throws(() => ctx.echtzeit.an({ nutzer: "anna" }, "konto.gesperrt", {}), /darf Echtzeit-Event 'konto.gesperrt' nicht senden/);
      await a.zu();
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });
});
