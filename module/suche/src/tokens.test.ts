import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { gewichte, stamm, tokens } from "./tokens";

describe("suche: Tokenizer", () => {
  test("Umlaut-Faltung: Mütze und muetze sind dasselbe Wort", () => {
    assert.deepEqual(tokens("Mütze"), tokens("muetze"));
    assert.deepEqual(tokens("Größe Straße"), ["groess", "strass"]);
  });

  test("Stemming: Mützen = Mütze; ss bleibt; Stamm mindestens 4 Zeichen", () => {
    assert.deepEqual(tokens("Mützen"), tokens("Mütze"));
    assert.equal(stamm("kuss"), "kuss");
    assert.equal(stamm("Wolle".toLowerCase()), "woll");
    assert.equal(stamm("haus"), "haus");
    assert.equal(stamm("tische"), "tisch");
    assert.equal(stamm("bei"), "bei");
    assert.equal(stamm("lieferungen"), "lief"); // zwei Endungen: ungen, dann er
  });

  test("camelCase wird getrennt, Ziffern bleiben, Einzelzeichen fallen weg", () => {
    assert.deepEqual(tokens("WollMütze100 a"), ["woll", "muetz", "100"]);
  });

  test("Stoppwörter fallen raus, nur Stoppwörter ergibt eine leere Liste", () => {
    assert.deepEqual(tokens("Der Hund und die Katze"), ["hund", "katz"]);
    assert.deepEqual(tokens("the and der die das"), []);
    assert.deepEqual(tokens("   "), []);
  });

  test("Titel zählt doppelt, laenge ist die gewichtete Tokenzahl", () => {
    const { terme, laenge } = gewichte("Wolle", "Wolle Socken");
    assert.equal(terme.get("woll"), 3);
    assert.equal(terme.get("sock"), 1);
    assert.equal(laenge, 4);
  });
});
