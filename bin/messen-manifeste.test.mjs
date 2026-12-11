// A7: Manifeste nennen ihre Ollama-Modelle in bedarf.modelle (Werte null bis Saos misst).
// Liest module/<n>/dist (vorher: npm run build -w module). Black-Box, keine Modul-Imports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const manifest = (n) => require(join(wurzel, "module", n, "dist", "index.js")).default;
const { pruefeManifest } = require(join(wurzel, "packages", "kernel", "dist", "index.js"));
const NULLEN = { ramMb: null, vramMb: null, gemessenAm: null, messMaschine: null };

test("belege nennt qwen2.5vl:7b mit Nullwerten, Manifest gültig", () => {
  const m = manifest("belege");
  assert.deepEqual(pruefeManifest(m), []);
  assert.deepEqual(m.bedarf.modelle, [{ modell: "qwen2.5vl:7b", ...NULLEN }]);
});

test("wissen nennt bge-m3 und qwen2.5vl:7b mit Nullwerten, Manifest gültig", () => {
  const m = manifest("wissen");
  assert.deepEqual(pruefeManifest(m), []);
  const nach = Object.fromEntries(m.bedarf.modelle.map((e) => [e.modell, e]));
  assert.deepEqual(Object.keys(nach).sort(), ["bge-m3", "qwen2.5vl:7b"]);
  assert.deepEqual(nach["bge-m3"], { modell: "bge-m3", ...NULLEN });
  assert.deepEqual(nach["qwen2.5vl:7b"], { modell: "qwen2.5vl:7b", ...NULLEN });
});
