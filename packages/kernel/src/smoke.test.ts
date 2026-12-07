import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { erstelleHost } from "./http/host";
import { ladeKernel } from "./kernel";
import type { ModulManifest } from "./manifest";
import { smokeCli } from "./smoke-cli";

const basis = (name: string, smoke: ModulManifest["smoke"], extra: Partial<ModulManifest<any>> = {}): ModulManifest<any> => ({
  name, version: "0.1.0", zweck: `Modul ${name}.`, braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke, ...extra,
});

describe("Smoke-Runner (k14)", () => {
  test("führt alle smoke() in Startreihenfolge aus, rot und Zeitüberschreitung werden gemeldet", async () => {
    const reihe: string[] = [];
    const k = await ladeKernel({
      manifeste: [
        basis("bb", async (ctx) => { reihe.push(ctx.name); throw new Error("Tabelle fehlt"); }, { braucht: ["aa"] }),
        basis("aa", async (ctx) => { reihe.push(ctx.name); }),
        basis("cc", () => new Promise(() => {})),
      ],
      tenant: { module: { aa: {}, bb: {}, cc: {} } }, log: () => {},
    });
    const b = await k.smoke(50);
    assert.deepEqual(reihe, ["aa", "bb"]);
    assert.equal(b.ok, false);
    assert.deepEqual(b.ergebnisse.map((e) => [e.modul, e.ok, e.fehler]), [
      ["konto", true, undefined], ["dsgvo", true, undefined], ["aa", true, undefined], ["bb", false, "Tabelle fehlt"], ["cc", false, "Zeitüberschreitung nach 50 ms"],
    ]);
  });

  test("POST /api/kernel/smoke: 200 grün, 503 rot, 403 ohne kernel.admin", async () => {
    let rot = false;
    const k = await ladeKernel({ manifeste: [basis("aa", async () => { if (rot) throw new Error("x"); })], tenant: { module: { aa: {} } }, log: () => {} });
    let rechte: ReadonlySet<string> = k.rechte;
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => ({ id: "u", rechte }) });
    const { port } = await host.starten(0);
    try {
      const url = `http://127.0.0.1:${port}/api/kernel/smoke`;
      assert.equal((await fetch(url, { method: "POST" })).status, 200);
      rot = true;
      const r = await fetch(url, { method: "POST" });
      assert.equal(r.status, 503);
      assert.equal((await r.json()).ergebnisse.find((e: { modul: string }) => e.modul === "aa").fehler, "x");
      rechte = new Set();
      assert.equal((await fetch(url, { method: "POST" })).status, 403);
    } finally {
      await host.stoppen();
    }
  });
});

describe("Smoke-CLI (k14)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kernel-smoke-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const datei = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };
  const modul = (name: string, smoke: string) =>
    `{ name: "${name}", version: "0.1.0", zweck: "x", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: ${smoke} }`;
  const tenant = datei("tenant.json", JSON.stringify({ slug: "t", module: { gruen: {}, rot: {} } }));
  const nurGruen = datei("gruen.json", JSON.stringify({ module: { gruen: {} } }));
  const module = datei("module.mjs", `export const manifeste = [${modul("gruen", "async () => {}")}, ${modul("rot", "async () => { throw new Error('kaputt') }")}];`);
  const cli = join(__dirname, "smoke-cli.js");

  test("roter Smoke → Exit 1, grün → Exit 0 (echter Prozess)", () => {
    const rot = spawnSync(process.execPath, [cli, "--tenant", tenant, "--module", module, "--ohne-db"], { encoding: "utf8" });
    assert.equal(rot.status, 1, rot.stderr);
    assert.match(rot.stdout, /OK {3}gruen/);
    assert.match(rot.stdout, /ROT {2}rot \(\d+ ms\): kaputt/);
    assert.match(rot.stdout, /Smoke ROT/);
    const gruen = spawnSync(process.execPath, [cli, "--tenant", nurGruen, "--module", module, "--ohne-db"], { encoding: "utf8" });
    assert.equal(gruen.status, 0, gruen.stdout + gruen.stderr);
  });

  test("Aufruf- und Startfehler → Exit 2", async () => {
    const z: string[] = [];
    const aus = (s: string) => z.push(s);
    assert.equal(await smokeCli([], {}, aus), 2);
    assert.equal(await smokeCli(["--tenant", tenant, "--module", module], {}, aus), 2);
    assert.match(z.at(-1)!, /Umgebung fehlt: KERNEL_MIGRATOR_URL/);
    assert.equal(await smokeCli(["--tenant", tenant, "--module", datei("leer.mjs", "export const x = 1;"), "--ohne-db"], {}, aus), 2);
    assert.match(z.at(-1)!, /exportiert kein Array/);
    assert.equal(await smokeCli(["--tenant", datei("t2.json", '{"module":{"fehlt":{}}}'), "--module", module, "--ohne-db"], {}, aus), 2);
    assert.match(z.at(-1)!, /'fehlt' ist aktiviert, aber nicht vorhanden/);
    assert.equal(await smokeCli(["--tenant", "gibtsnicht", "--module", module, "--ohne-db"], {}, aus), 2);
    assert.match(z.at(-1)!, /clients\/gibtsnicht\/tenant.json/);
  });
});
