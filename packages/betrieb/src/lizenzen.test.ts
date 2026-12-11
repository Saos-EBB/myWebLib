import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const skript = join(__dirname, "..", "..", "..", "bin", "lizenzen.mjs");
let wurzeln: string[] = [];

/** Legt eine Fixture-Wurzel mit node_modules an. Schlüssel = Pfad unter node_modules, Wert = package.json-Inhalt. */
async function wurzel(pakete: Record<string, object>, ausnahmen?: object): Promise<string> {
  const w = await mkdtemp(join(tmpdir(), "lizenzen-"));
  wurzeln.push(w);
  await writeFile(join(w, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
  for (const [pfad, pj] of Object.entries(pakete)) {
    const dir = join(w, "node_modules", pfad);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify(pj));
  }
  if (ausnahmen) await writeFile(join(w, "lizenzen-ausnahmen.json"), JSON.stringify(ausnahmen));
  return w;
}
const lauf = (w: string) => spawnSync("node", [skript, w], { encoding: "utf8" });
const p = (name: string, license: unknown, extra: object = {}) => ({ name, version: "1.0.0", license, ...extra });

after(async () => { for (const w of wurzeln) await rm(w, { recursive: true, force: true }); });

describe("A1 bin/lizenzen.mjs", () => {
  test("nur erlaubte Lizenzen (MIT, ISC, Apache-2.0, scoped, verschachtelt): Exit 0", async () => {
    const w = await wurzel({
      a: p("a", "MIT"),
      b: p("b", "ISC"),
      c: p("c", "Apache-2.0"),
      "@x/y": p("@x/y", "BSD-3-Clause"),
      "a/node_modules/b2": p("b2", "MIT"),
    });
    const r = lauf(w);
    assert.equal(r.status, 0, r.stderr);
  });

  test("GPL-3.0: Exit 1, Paketname auf stderr", async () => {
    const w = await wurzel({ ok: p("ok", "MIT"), "boese-lib": p("boese-lib", "GPL-3.0") });
    const r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /boese-lib/);
  });

  test("GPL im verschachtelten Paket wird gefunden", async () => {
    const w = await wurzel({ a: p("a", "MIT"), "a/node_modules/tief-gpl": p("tief-gpl", "GPL-3.0") });
    const r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /tief-gpl/);
  });

  test("(MIT OR GPL-3.0): Exit 0", async () => {
    const w = await wurzel({ dual: p("dual", "(MIT OR GPL-3.0)") });
    assert.equal(lauf(w).status, 0);
  });

  test("MIT AND GPL-3.0: Exit 1", async () => {
    const w = await wurzel({ beides: p("beides", "MIT AND GPL-3.0") });
    const r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /beides/);
  });

  test("licenses-Array mit MIT: Exit 0", async () => {
    const w = await wurzel({ alt: { name: "alt", version: "1.0.0", licenses: [{ type: "MIT", url: "https://example.org" }] } });
    assert.equal(lauf(w).status, 0);
  });

  test("GPL-Paket in lizenzen-ausnahmen.json: Exit 0", async () => {
    const w = await wurzel(
      { frei: p("frei", "GPL-3.0") },
      [{ paket: "frei", lizenz: "GPL-3.0", grund: "Testausnahme" }]);
    const r = lauf(w);
    assert.equal(r.status, 0, r.stderr);
  });

  test("Ausnahme gilt nur für das genannte Paket", async () => {
    const w = await wurzel(
      { frei: p("frei", "GPL-3.0"), andere: p("andere", "GPL-3.0") },
      [{ paket: "frei", lizenz: "GPL-3.0", grund: "Testausnahme" }]);
    const r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /andere/);
  });
  test("OFL-1.1 wird nur gemeldet: Exit 0, Paketname auf stdout", async () => {
    const w = await wurzel({ ok: p("ok", "MIT"), "@fontsource/schrift": p("@fontsource/schrift", "OFL-1.1") });
    const r = lauf(w);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /@fontsource\/schrift/);
  });

  test("OFL-1.1 AND GPL-3.0 bleibt ein Verstoß: Exit 1", async () => {
    const w = await wurzel({ x: p("x", "OFL-1.1 AND GPL-3.0") });
    const r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /x@1\.0\.0/);
  });
});
