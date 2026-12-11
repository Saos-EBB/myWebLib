// A7: Rechen- und Schreibteile von messen (bin/messen-lib.mjs), ohne echte Last.
// Erwartete Exporte von bin/messen-lib.mjs:
//   zuwachsRamMb(spitzeMb, basisMb) -> ganze MB, aufgerundet, >= 0
//   zuwachsCpuKerne(spitze, basis)  -> Kerne, auf 0,1 aufgerundet, >= 0
//   maschinenName(info?)            -> info = { cpuModell, threads, ramMb, os }; ohne Argument echte Maschine
//   ersetzeBedarf(quelle, werte)    -> neue Quelle; werte = Teilmenge von { ramMb, cpuKerne, diskMb, gpu, gemessenAm, messMaschine }
//   ersetzeModellWerte(quelle, modell, werte) -> wie oben für den Eintrag { modell: "<name>", ... } in bedarf.modelle
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const lib = await import(join(dirname(fileURLToPath(import.meta.url)), "messen-lib.mjs"));
const { zuwachsRamMb, zuwachsCpuKerne, maschinenName, ersetzeBedarf, ersetzeModellWerte } = lib;

describe("A7 zuwachsRamMb", () => {
  test("Spitze minus Basis", () => assert.equal(zuwachsRamMb(300, 200), 100));
  test("aufgerundet auf ganze MB", () => {
    assert.equal(zuwachsRamMb(200.2, 200), 1);
    assert.equal(zuwachsRamMb(300.9, 200), 101);
  });
  test("nie negativ", () => assert.equal(zuwachsRamMb(150, 200), 0));
  test("gleich -> 0", () => assert.equal(zuwachsRamMb(200, 200), 0));
});

describe("A7 zuwachsCpuKerne", () => {
  test("Spitze minus Basis", () => assert.equal(zuwachsCpuKerne(1.5, 1.0), 0.5));
  test("aufgerundet auf 0,1", () => {
    assert.equal(zuwachsCpuKerne(1.21, 1.0), 0.3);
    assert.equal(zuwachsCpuKerne(1.01, 1.0), 0.1);
  });
  test("Gleitkomma-Rauschen rundet nicht eine Stufe zu hoch", () => assert.equal(zuwachsCpuKerne(1.3, 1.0), 0.3));
  test("nie negativ", () => assert.equal(zuwachsCpuKerne(0.2, 0.9), 0));
});

describe("A7 maschinenName", () => {
  test("enthält CPU-Modell, Threads, RAM und OS", () => {
    const n = maschinenName({ cpuModell: "Testchip X1", threads: 12, ramMb: 32768, os: "Linux 6.1" });
    for (const teil of ["Testchip X1", "12", "Linux 6.1"]) assert.ok(n.includes(teil), `${teil} fehlt in "${n}"`);
    assert.match(n, /32/);
  });
  test("echte Maschine liefert nicht-leeren Namen", () => {
    const n = maschinenName();
    assert.equal(typeof n, "string");
    assert.ok(n.trim().length > 0);
  });
});

const QUELLE = `import { x } from "y";
const config = { ramMb: null, cpuKerne: null };
export default {
  name: "probe",
  bedarf: { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null },
  braucht: ["upload"],
  weiteres: { ramMb: 1, gpu: true },
};
`;
const WERTE = { ramMb: 120, cpuKerne: 0.4, diskMb: 7, gpu: false, gemessenAm: "2026-12-11", messMaschine: "Testrechner" };

describe("A7 ersetzeBedarf", () => {
  test("setzt die Werte im bedarf-Objekt", () => {
    const neu = ersetzeBedarf(QUELLE, WERTE);
    assert.match(neu, /bedarf:\s*\{[^}]*ramMb:\s*120\b/);
    assert.match(neu, /cpuKerne:\s*0\.4\b/);
    assert.match(neu, /diskMb:\s*7\b/);
    assert.match(neu, /gpu:\s*false\b/);
    assert.match(neu, /gemessenAm:\s*"2026-12-11"/);
    assert.match(neu, /messMaschine:\s*"Testrechner"/);
  });
  test("Rest der Datei bleibt unverändert", () => {
    const neu = ersetzeBedarf(QUELLE, WERTE);
    const zeile = (s) => s.split("\n").filter((l) => !l.includes("bedarf:"));
    assert.deepEqual(zeile(neu), zeile(QUELLE));
    assert.equal(neu.split("\n").length, QUELLE.split("\n").length);
  });
  test("idempotent", () => {
    const einmal = ersetzeBedarf(QUELLE, WERTE);
    assert.equal(ersetzeBedarf(einmal, WERTE), einmal);
  });
  test("neue Messung ersetzt alte Werte", () => {
    const neu = ersetzeBedarf(ersetzeBedarf(QUELLE, WERTE), { ...WERTE, ramMb: 99 });
    assert.match(neu, /ramMb:\s*99\b/);
    assert.doesNotMatch(neu, /ramMb:\s*120\b/);
  });
  test("fehlgeschlagene Messung (null) bleibt null", () => {
    const neu = ersetzeBedarf(QUELLE, { ...WERTE, ramMb: null, cpuKerne: null });
    assert.match(neu, /bedarf:\s*\{[^}]*ramMb:\s*null/);
    assert.match(neu, /cpuKerne:\s*null/);
    assert.match(neu, /diskMb:\s*7\b/);
  });
  test("Quelle ohne bedarf-Objekt wirft", () => {
    assert.throws(() => ersetzeBedarf("export default { name: 'x' };\n", WERTE), /bedarf/);
  });
});

const MQUELLE = `export default {
  bedarf: {
    ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null,
    modelle: [
      { modell: "bge-m3", ramMb: null, vramMb: null, gemessenAm: null, messMaschine: null },
      { modell: "qwen2.5vl:7b", ramMb: null, vramMb: null, gemessenAm: null, messMaschine: null },
    ],
  },
};
`;

describe("A7 ersetzeModellWerte", () => {
  const W = { ramMb: 6200, vramMb: 5800, gemessenAm: "2026-12-11", messMaschine: "Testrechner" };
  test("ersetzt nur den genannten Modelleintrag", () => {
    const neu = ersetzeModellWerte(MQUELLE, "qwen2.5vl:7b", W);
    assert.match(neu, /modell:\s*"qwen2\.5vl:7b",\s*ramMb:\s*6200,\s*vramMb:\s*5800,\s*gemessenAm:\s*"2026-12-11",\s*messMaschine:\s*"Testrechner"/);
    assert.match(neu, /modell:\s*"bge-m3",\s*ramMb:\s*null,\s*vramMb:\s*null/);
    assert.match(neu, /bedarf:\s*\{\s*ramMb:\s*null/);
  });
  test("idempotent", () => {
    const einmal = ersetzeModellWerte(MQUELLE, "bge-m3", W);
    assert.equal(ersetzeModellWerte(einmal, "bge-m3", W), einmal);
  });
  test("fehlgeschlagene Messung (null) bleibt null", () => {
    const neu = ersetzeModellWerte(MQUELLE, "bge-m3", { ...W, ramMb: null, vramMb: null });
    assert.match(neu, /modell:\s*"bge-m3",\s*ramMb:\s*null,\s*vramMb:\s*null/);
  });
  test("unbekanntes Modell wirft", () => {
    assert.throws(() => ersetzeModellWerte(MQUELLE, "gibt-es-nicht", W), /gibt-es-nicht/);
  });
});
