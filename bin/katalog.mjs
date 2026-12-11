#!/usr/bin/env node
// A1: schreibt katalog.json (Repo-Root) aus den Manifesten aller module/*/dist/index.js.
// Vorher bauen: npm run katalog erledigt das.
import { readdirSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { baueKatalog, pruefeManifest } = require(join(wurzel, "packages", "kernel", "dist", "index.js"));

const manifeste = [];
for (const d of readdirSync(join(wurzel, "module"), { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const datei = join(wurzel, "module", d.name, "dist", "index.js");
  if (!existsSync(datei)) { console.error(`${d.name}: dist/index.js fehlt (erst bauen)`); process.exit(1); }
  const m = require(datei).default;
  const fehler = typeof m === "function" ? ["default export ist eine Funktion (Fabrik), kein Manifest"] : pruefeManifest(m);
  if (fehler.length) { console.error(`${d.name}: ${fehler.join("; ")}`); process.exit(1); }
  manifeste.push(m);
}
try {
  writeFileSync(join(wurzel, "katalog.json"), JSON.stringify(baueKatalog(manifeste), null, 2) + "\n");
} catch (e) { console.error(e.message); process.exit(1); }
console.log(`katalog.json: ${manifeste.length} Module`);
