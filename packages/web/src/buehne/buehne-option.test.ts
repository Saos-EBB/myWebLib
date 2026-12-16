import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { optionsWahl } from "./buehne.js";

describe("Szene: Optionen der Seite (U-s2)", () => {
  test("optionsWahl: gültiges Detail, Farbe nur als Hex, alles andere wird ignoriert", () => {
    assert.deepEqual(optionsWahl({ schluessel: "flavor", wert: "zirbe", farbe: "#1f5a3a" }), { schluessel: "flavor", wert: "zirbe", farbe: "#1f5a3a" });
    assert.deepEqual(optionsWahl({ schluessel: "ram", wert: "32gb" }), { schluessel: "ram", wert: "32gb" });
    assert.deepEqual(optionsWahl({ schluessel: "ram", wert: "32gb", farbe: "red" }), { schluessel: "ram", wert: "32gb" }, "Farbe nur als Hex");
    for (const falsch of [null, undefined, "x", 5, {}, { schluessel: 1, wert: "a" }, { schluessel: "a", wert: 2 }, { schluessel: "a".repeat(41), wert: "b" }]) assert.equal(optionsWahl(falsch), null, JSON.stringify(falsch));
  });
});
