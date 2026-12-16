import assert from "node:assert/strict";
import { test } from "node:test";
import { pruefeManifest } from "@mylib/kernel";
import belege from "./index";

test("belege: Manifest live mit Admin-Seiten (Prüfliste, Export)", () => {
  assert.equal(belege.status, "live");
  assert.equal(belege.ui?.admin, "./ui/admin");
  assert.deepEqual(belege.ui?.seiten, undefined);
  assert.deepEqual(pruefeManifest(belege), []);
});
