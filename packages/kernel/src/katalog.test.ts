import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineModul } from "./manifest";
import { baueKatalog } from "./index";

// Fixture liegt im Quellordner (tsc kopiert keine JSON-Dateien nach dist): dist/ -> ../src/fixtures
const erwartet = JSON.parse(readFileSync(join(__dirname, "..", "src", "fixtures", "katalog.erwartet.json"), "utf8"));

const leer = { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null };
const modul = (name: string, zweck: string, braucht: string[], extra: Record<string, unknown>) =>
  ({ ...defineModul({ name, version: "0.1.0", zweck, braucht, rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} }), ...extra }) as any;

const alpha = modul("alpha", "Erstes Testmodul.", [], { status: "live", bedarf: { ramMb: 256, cpuKerne: 1, diskMb: 100, gpu: false, gemessenAm: "2026-12-01", messMaschine: "testrechner" } });
const mitte = modul("mitte", "Zweites Testmodul.", ["alpha"], { status: "in-arbeit", bedarf: leer });
const zeta = modul("zeta", "Drittes Testmodul.", ["alpha", "mitte"], { status: "geplant", bedarf: leer });

describe("A1 Katalog", () => {
  test("entspricht dem Snapshot, sortiert nach id", () => {
    assert.deepEqual(baueKatalog([zeta, alpha, mitte]), erwartet);
  });

  test("Reihenfolge der Eingabe ändert nichts", () => {
    assert.deepEqual(baueKatalog([mitte, zeta, alpha]), baueKatalog([alpha, mitte, zeta]));
  });

  test("Manifest ohne status wirft, Meldung nennt das Modul", () => {
    const kaputt = modul("ohnestatus", "x", [], { bedarf: leer });
    assert.throws(() => baueKatalog([alpha, kaputt]), /ohnestatus/);
  });

  test("Manifest ohne bedarf wirft, Meldung nennt das Modul", () => {
    const kaputt = modul("ohnebedarf", "x", [], { status: "live" });
    assert.throws(() => baueKatalog([alpha, kaputt]), /ohnebedarf/);
  });
});
