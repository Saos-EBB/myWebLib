import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { defineModul, pruefeManifest } from "./manifest";

const basis = defineModul({
  name: "demo", version: "0.1.0", zweck: "Tut etwas.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});
const leer = { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null };
const gemessen = { ramMb: 512, cpuKerne: 2, diskMb: 1024, gpu: false, gemessenAm: "2026-12-01", messMaschine: "hetzner-cx22" };
const fehler = (m: unknown) => pruefeManifest(m).join("\n");

describe("A1 Manifest: status und bedarf", () => {
  test("ohne status und bedarf bleibt gültig (optional)", () => {
    assert.deepEqual(pruefeManifest(basis), []);
  });

  test("status + bedarf mit lauter null-Werten ist gültig", () => {
    assert.deepEqual(pruefeManifest({ ...basis, status: "geplant", bedarf: leer }), []);
  });

  test("alle drei Statuswerte sind gültig", () => {
    for (const status of ["live", "in-arbeit", "geplant"]) {
      assert.deepEqual(pruefeManifest({ ...basis, status, bedarf: leer }), [], status);
    }
  });

  test("gemessene Werte sind gültig", () => {
    assert.deepEqual(pruefeManifest({ ...basis, status: "live", bedarf: gemessen }), []);
  });

  test("ramMb als Text ist ungültig", () => {
    assert.notEqual(fehler({ ...basis, status: "live", bedarf: { ...gemessen, ramMb: "viel" } }), "");
  });

  test("gpu als Zahl ist ungültig", () => {
    assert.notEqual(fehler({ ...basis, status: "live", bedarf: { ...gemessen, gpu: 1 } }), "");
  });

  test("gemessenAm im falschen Format ist ungültig", () => {
    assert.notEqual(fehler({ ...basis, status: "live", bedarf: { ...gemessen, gemessenAm: "gestern" } }), "");
  });

  test("unbekannter status ist ungültig", () => {
    assert.notEqual(fehler({ ...basis, status: "fertig", bedarf: leer }), "");
  });

  test("fehlender Schlüssel in bedarf ist ungültig", () => {
    const { diskMb: _weg, ...ohneDisk } = leer;
    assert.notEqual(fehler({ ...basis, status: "live", bedarf: ohneDisk }), "");
  });

  test("unbekannter Schlüssel in bedarf ist ungültig (strict)", () => {
    assert.notEqual(fehler({ ...basis, status: "live", bedarf: { ...leer, extra: 1 } }), "");
  });
});
