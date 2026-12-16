import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SpieleConfig } from "./config";

const A = { hausPct: 10, gewinnerPct: 30, chunkPct: 5, maxProWetterPct: 20 };

describe("SpieleConfig", () => {
  test("Standard: Geldfelder null, Wetten aus, Spielregeln aus der Quelle", () => {
    const c = SpieleConfig.parse({});
    assert.deepEqual([c.einsatz, c.wetten, c.aufteilung, c.kommentarBonus], [null, false, null, null]);
    assert.deepEqual(c.aktiv, ["beef", "teeth", "badges"]);
    assert.deepEqual(c.spielarten, ["rps", "tictactoe", "mastermind", "reaction"]);
    assert.deepEqual([c.zaehneProKette, c.bereitFristSek, c.zugFristSek, c.antwortFristStunden, c.exilStunden, c.badgeFaktor, c.kommentarFensterMin], [15, 1800, 180, 24, 24, 4, 5]);
    assert.deepEqual(c.dauerSek, { min: 900, max: 172_800, standard: 86_400 });
  });
  test("wetten: true ohne einsatz oder ohne aufteilung → Fehler", () => {
    assert.equal(SpieleConfig.safeParse({ wetten: true }).success, false);
    assert.equal(SpieleConfig.safeParse({ wetten: true, einsatz: 10 }).success, false);
    assert.equal(SpieleConfig.safeParse({ wetten: true, aufteilung: A }).success, false);
    assert.equal(SpieleConfig.safeParse({ wetten: true, einsatz: 10, aufteilung: A }).success, true);
  });
  test("einsatz ohne aufteilung → Fehler (sonst verschwindet das Geld)", () => {
    assert.equal(SpieleConfig.safeParse({ einsatz: 10 }).success, false);
    assert.equal(SpieleConfig.safeParse({ einsatz: 10, aufteilung: A }).success, true);
  });
  test("ungültige Werte: Aufteilung über 100 %, dauerSek durcheinander, unbekanntes Feld, Spiel unbekannt", () => {
    assert.equal(SpieleConfig.safeParse({ einsatz: 1, aufteilung: { ...A, hausPct: 80, gewinnerPct: 30 } }).success, false);
    assert.equal(SpieleConfig.safeParse({ dauerSek: { min: 5000, max: 1000, standard: 2000 } }).success, false);
    assert.equal(SpieleConfig.safeParse({ gibtsnicht: 1 }).success, false);
    assert.equal(SpieleConfig.safeParse({ aktiv: ["poker"] }).success, false);
    assert.equal(SpieleConfig.safeParse({ einsatz: 0 }).success, false);
    assert.equal(SpieleConfig.safeParse({ kommentarBonus: -1 }).success, false);
  });
});
