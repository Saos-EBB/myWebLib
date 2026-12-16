import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { schrittFortschritt } from "./buehne.js";

// Fenster 1000 hoch, breit: Ankerlinie bei 550.
const rects = (tops: number[], h = 800) => tops.map((top) => ({ top, height: h }));

describe("schrittFortschritt (Scroll-Story)", () => {
  test("Seitenanfang: 0, erster Schritt zählt ab Seitenanfang", () => {
    assert.equal(schrittFortschritt(rects([100, 900, 1700]), 0, 1000, 1400), 0);
    const mitte = schrittFortschritt(rects([-100, 700, 1500]), 300, 1000, 1400);
    assert.ok(mitte > 0 && mitte < 1);
  });
  test("zweiter Schritt erreicht die Ankerlinie: genau 1, danach Nachkommastellen", () => {
    assert.equal(schrittFortschritt(rects([-800, 550, 1350]), 800, 1000, 1400), 1);
    assert.equal(schrittFortschritt(rects([-1200, 150, 950]), 1200, 1000, 1400), 1.5);
  });
  test("letzter Schritt weit durch: Fortschritt klemmt bei Index + 1", () => {
    assert.equal(schrittFortschritt(rects([-3000, -2200, -1400]), 3000, 1000, 1400), 3);
  });
  test("Handy (≤ 820 breit): Ankerlinie bei 74 %, früher im zweiten Schritt", () => {
    assert.equal(schrittFortschritt(rects([-800, 700, 1500]), 800, 1000, 400), 1.05);
    assert.equal(schrittFortschritt(rects([-800, 700, 1500]), 800, 1000, 1400), 1);
  });
  test("keine Schritte: 0", () => {
    assert.equal(schrittFortschritt([], 0, 1000, 1400), 0);
  });
});
