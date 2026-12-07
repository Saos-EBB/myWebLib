import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { modulImporte } from "./struktur";

const w = mkdtempSync(join(tmpdir(), "kernel-struktur-"));
after(() => rmSync(w, { recursive: true, force: true }));
const datei = (p: string, text: string) => { mkdirSync(dirname(join(w, p)), { recursive: true }); writeFileSync(join(w, p), text); };

test("kein Modul importiert ein anderes (k14)", () => {
  datei("katalog/src/index.ts", [
    'import { z } from "zod";',
    'import { defineModul } from "@mylib/kernel";',
    'import { preis } from "./preis";',
    'import { hilfe } from "../src/hilfe";',
  ].join("\n"));
  datei("katalog/src/preis.ts", "export const preis = 1;");
  datei("bestellung/src/index.ts", [
    'import { preis } from "../../katalog/src/preis";',
    'export { x } from "@mylib/modul-katalog";',
    'const y = await import("../../katalog/src/index.js");',
    'const z = require("../../../geheim");',
    'import "@mylib/modul-bestellung";',
  ].join("\n"));
  datei("bestellung/node_modules/x/index.js", 'require("../../../katalog/src/preis")');
  const v = modulImporte(w).map((x) => `${x.datei}:${x.zeile} ${x.ziel}`);
  assert.deepEqual(v, [
    "bestellung/src/index.ts:1 katalog",
    "bestellung/src/index.ts:2 katalog",
    "bestellung/src/index.ts:3 katalog",
    "bestellung/src/index.ts:4 außerhalb der Module",
  ]);
});

test("echtes Repo: module/* importieren sich nicht gegenseitig (k14/3)", () => {
  const wurzel = join(__dirname, "..", "..", "..", "module");
  assert.deepEqual(modulImporte(wurzel), []);
});
