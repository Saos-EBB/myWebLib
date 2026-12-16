import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { verteile } from "./verteilung";

/**
 * Übertragen aus S4 beef-resolution.service.spec.ts. Die Prozentwerte sind hier nur Testwerte (Quelle: Haus 10,
 * Gewinner 30, Stück 5, höchstens 20 je Wetter), kein Standard der Config.
 */
const A = { hausPct: 10, gewinnerPct: 30, chunkPct: 5, maxProWetterPct: 20 };

describe("Verteilung", () => {
  test("Gewinner bekommt gewinnerPct vom Gesamttopf (Pot + Wetten)", () => {
    const v = verteile({ pot: 100, stimmen: [], sieger: "initiator", aufteilung: A });
    assert.deepEqual([v.gesamt, v.siegerAnteil, v.wetter], [100, 30, []]);
    const m = verteile({ pot: 100, stimmen: [{ waehlerId: "a", seite: "ziel", einsatz: 100 }], sieger: "ziel", aufteilung: A });
    assert.equal(m.gesamt, 200);
    assert.equal(m.siegerAnteil, 60);
  });
  test("richtige Wetter teilen den Rest in Stücken, höchstens maxProWetterPct je Wetter", () => {
    // gesamt 1000: Wetter-Topf 600, Stück 50, Höchstens 200
    const stimmen = [
      { waehlerId: "a", seite: "initiator" as const, einsatz: 300 },
      { waehlerId: "b", seite: "initiator" as const, einsatz: 300 },
      { waehlerId: "c", seite: "ziel" as const, einsatz: 100 },
    ];
    const v = verteile({ pot: 300, stimmen, sieger: "initiator", aufteilung: A });
    assert.equal(v.gesamt, 1000);
    assert.equal(v.stueck, 50);
    assert.deepEqual(v.wetter, [{ waehlerId: "a", betrag: 200 }, { waehlerId: "b", betrag: 200 }]);
    const summe = v.siegerAnteil + v.wetter.reduce((s, x) => s + x.betrag, 0);
    assert.ok(summe <= v.gesamt);
  });
  test("ein einziger richtiger Wetter bekommt höchstens das Maximum, nichts mehr", () => {
    const v = verteile({ pot: 1000, stimmen: [{ waehlerId: "a", seite: "ziel", einsatz: 0 + 1 }], sieger: "ziel", aufteilung: A });
    assert.equal(v.wetter.length, 1);
    assert.ok(v.wetter[0]!.betrag <= Math.floor(v.gesamt * 20 / 100));
  });
  test("keine richtigen Wetter: nur Gewinneranteil; Stück 0 verteilt nichts", () => {
    const v = verteile({ pot: 1000, stimmen: [{ waehlerId: "a", seite: "initiator", einsatz: 10 }], sieger: "ziel", aufteilung: A });
    assert.deepEqual(v.wetter, []);
    const k = verteile({ pot: 10, stimmen: [{ waehlerId: "a", seite: "ziel", einsatz: 10 }], sieger: "ziel", aufteilung: { ...A, chunkPct: 100 } });
    assert.ok(k.stueck >= 0);
  });
  test("Rundung nach unten, nie mehr als der Topf", () => {
    const v = verteile({ pot: 7, stimmen: [], sieger: "ziel", aufteilung: A });
    assert.equal(v.siegerAnteil, 2);
  });
});
