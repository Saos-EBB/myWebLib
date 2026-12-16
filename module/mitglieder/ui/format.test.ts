import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { datum, euro, ibanKurz, parseEuro } from "./format";

describe("mitglieder: Formate", () => {
  test("euro: Ganzzahl-Cent, Komma, Tausenderpunkt, negativ", () => {
    assert.equal(euro(6000), "60,00 €");
    assert.equal(euro(5), "0,05 €");
    assert.equal(euro(-150), "-1,50 €");
    assert.equal(euro(123456789), "1.234.567,89 €");
    assert.equal(euro(0), "0,00 €");
  });
  test("parseEuro: Komma oder Punkt, höchstens 2 Stellen, sonst null", () => {
    assert.equal(parseEuro("60"), 6000);
    assert.equal(parseEuro("60,5"), 6050);
    assert.equal(parseEuro(" 60.50 "), 6050);
    assert.equal(parseEuro("0,05"), 5);
    for (const s of ["", "abc", "-1", "1,234", "1,", "1e3"]) assert.equal(parseEuro(s), null, s);
  });
  test("datum und ibanKurz", () => {
    assert.equal(datum("2031-03-05"), "05.03.2031");
    assert.equal(datum(null), "");
    assert.equal(ibanKurz("AT61 1904 3002 3457 3201"), "•".repeat(16) + "3201");
    assert.ok(!ibanKurz("AT611904300234573201").includes("1904"));
  });
});
