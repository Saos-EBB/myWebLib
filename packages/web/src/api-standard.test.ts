import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { erstelleApi } from "./api.js";

describe("erstelleApi ohne Optionen (U-s2)", () => {
  test("liefert immer dieselbe Funktion (stabil für Effekt-Abhängigkeiten), mit Optionen jeweils eine neue", () => {
    assert.equal(erstelleApi(), erstelleApi());
    assert.notEqual(erstelleApi({ fetch: globalThis.fetch }), erstelleApi({ fetch: globalThis.fetch }));
    assert.notEqual(erstelleApi({ fetch: globalThis.fetch }), erstelleApi());
  });
});
