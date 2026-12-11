import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { defineModul, type ModulManifest } from "./manifest";
import { ladeKernel } from "./kernel";
import * as kernelExport from "./index";

const basis = { version: "0.1.0", zweck: "Test.", braucht: [] as string[], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine" as const, smoke: async () => {} };
const mod = (name: string, extra: Record<string, unknown> = {}) => defineModul({ ...basis, name, ...extra } as any) as ModulManifest;

const config = z.object({ marke: z.string().default("A") }).strict();
let letzteCtxName = "";
const ports = {
  verdoppeln: { ein: z.object({ n: z.number() }), aus: z.object({ n: z.number() }), fn: (e: { n: number }, ctx: any) => { letzteCtxName = `${ctx.name}:${ctx.config.marke}`; return { n: e.n * 2 }; } },
  kaputt: { ein: z.object({ n: z.number() }), aus: z.object({ n: z.number() }), fn: () => ({ n: "text" }) as any },
  wirft: { ein: z.object({}), aus: z.object({}), fn: async () => { throw new RangeError("boom-aus-fn"); } },
};
const a = mod("aa", { config, ports });
const b = mod("bb", { braucht: ["aa"] });
const c = mod("cc");
const d = mod("dd", { nutzt: ["aa"] });

const start = (manifeste: ModulManifest[], aktiv: string[]) =>
  ladeKernel({ manifeste, tenant: { module: Object.fromEntries(aktiv.map((n) => [n, {}])) }, log: () => {} });
const ctxVon = (k: Awaited<ReturnType<typeof start>>, n: string) => k.module.find((m) => m.manifest.name === n)!.kontext as any;

describe("Kernel-Ports", () => {
  test("PortFehler wird exportiert", () => {
    assert.equal(typeof (kernelExport as any).PortFehler, "function");
  });

  test("braucht-Modul ruft a.verdoppeln und bekommt das Ergebnis; fn läuft im Kontext des Anbieters", async () => {
    const k = await start([a, b], ["aa", "bb"]);
    try {
      assert.deepEqual(await ctxVon(k, "bb").ports.aa.verdoppeln({ n: 21 }), { n: 42 });
      assert.equal(letzteCtxName, "aa:A");
    } finally { await k.stoppen(); }
  });

  test("nutzt-Modul mit aktivem Anbieter sieht den Port", async () => {
    const k = await start([a, d], ["aa", "dd"]);
    try { assert.deepEqual(await ctxVon(k, "dd").ports.aa.verdoppeln({ n: 1 }), { n: 2 }); } finally { await k.stoppen(); }
  });

  test("Modul ohne braucht/nutzt sieht ctx.ports.aa nicht", async () => {
    const k = await start([a, b, c], ["aa", "bb", "cc"]);
    try { assert.equal(ctxVon(k, "cc").ports.aa, undefined); assert.equal("aa" in ctxVon(k, "cc").ports, false); } finally { await k.stoppen(); }
  });

  test("nutzt bei inaktivem Anbieter: ctx.ports.aa fehlt", async () => {
    const k = await start([a, d], ["dd"]);
    try { assert.equal(ctxVon(k, "dd").ports.aa, undefined); } finally { await k.stoppen(); }
  });

  test("ungültige Eingabe → PortFehler, fn läuft nicht", async () => {
    const k = await start([a, b], ["aa", "bb"]);
    letzteCtxName = "";
    try {
      const PortFehler = (kernelExport as any).PortFehler;
      await assert.rejects(() => ctxVon(k, "bb").ports.aa.verdoppeln({ n: "x" }), (e: unknown) => e instanceof PortFehler);
      assert.equal(letzteCtxName, "");
    } finally { await k.stoppen(); }
  });

  test("ungültige Ausgabe des Anbieters → PortFehler", async () => {
    const k = await start([a, b], ["aa", "bb"]);
    try {
      await assert.rejects(() => ctxVon(k, "bb").ports.aa.kaputt({ n: 1 }), (e: unknown) => e instanceof (kernelExport as any).PortFehler);
    } finally { await k.stoppen(); }
  });

  test("Fehler aus fn kommt durch", async () => {
    const k = await start([a, b], ["aa", "bb"]);
    try {
      await assert.rejects(() => ctxVon(k, "bb").ports.aa.wirft({}), (e: any) => e instanceof RangeError && e.message === "boom-aus-fn");
    } finally { await k.stoppen(); }
  });

  test("Port-Name mit ungültigen Zeichen → Kernel startet nicht", async () => {
    for (const name of ["Gross", "mit-strich", "1zahl", "mit space", ""]) {
      const schlecht = mod("aa", { ports: { [name]: ports.verdoppeln } });
      await assert.rejects(() => start([schlecht], ["aa"]), /./, name);
    }
  });

  test("Nutzer greift schon in routen() auf ctx.ports zu und ruft die Funktion später auf", async () => {
    let gemerkt: ((e: unknown) => Promise<unknown>) | undefined;
    const nutzer = mod("ee", { nutzt: ["aa"], routen: (ctx: any) => {
      gemerkt = ctx.ports.aa.verdoppeln;
      return [{ methode: "GET", pfad: "/api/ee/x", oeffentlich: true, handler: () => gemerkt!({ n: 4 }) }];
    } });
    const k = await start([a, nutzer], ["aa", "ee"]);
    try {
      assert.equal(typeof gemerkt, "function");
      assert.deepEqual(await gemerkt!({ n: 4 }), { n: 8 });
    } finally { await k.stoppen(); }
  });

  test("gegenseitiges nutzt ist ein Zyklus: Kernel startet nicht", async () => {
    const mk = (name: string, anderer: string) => mod(name, {
      nutzt: [anderer],
      ports: { ping: { ein: z.object({}), aus: z.object({ von: z.string() }), fn: () => ({ von: name }) } },
    });
    await assert.rejects(() => start([mk("aa", "bb"), mk("bb", "aa")], ["aa", "bb"]), /Zyklus.*aa, bb/s);
  });
});
