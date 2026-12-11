import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { defineModul } from "./manifest";
import { BedarfSchema, baueKatalog, pruefeManifest } from "./index";

// A7: optionales bedarf.modelle (additiv).
const leer = { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null };
const modellNull = { modell: "bge-m3", ramMb: null, vramMb: null, gemessenAm: null, messMaschine: null };
const modellGemessen = { modell: "qwen2.5vl:7b", ramMb: 6200, vramMb: 5800, gemessenAm: "2026-12-11", messMaschine: "Testrechner 8T 32GB Linux" };

const modul = (bedarf: unknown) =>
  ({ ...defineModul({ name: "probe", version: "0.1.0", zweck: "Testmodul.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} }), status: "live", bedarf }) as any;

describe("A7 BedarfSchema.modelle", () => {
  test("bedarf ohne modelle bleibt gültig", () => {
    assert.equal(BedarfSchema.safeParse(leer).success, true);
    assert.deepEqual(pruefeManifest(modul(leer)), []);
  });

  test("modelle mit Nullwerten ist gültig", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [modellNull] }).success, true);
    assert.deepEqual(pruefeManifest(modul({ ...leer, modelle: [modellNull] })), []);
  });

  test("modelle mit Messwerten und leere Liste sind gültig", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [modellGemessen, modellNull] }).success, true);
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [] }).success, true);
  });

  test("Datum muss YYYY-MM-DD sein", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, gemessenAm: "11.12.2026" }] }).success, false);
  });

  test("negative Werte werden abgelehnt", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, vramMb: -1 }] }).success, false);
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, ramMb: -1 }] }).success, false);
  });

  test("strict: unbekanntes Feld im Modelleintrag wird abgelehnt", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, extra: 1 }] }).success, false);
  });

  test("modell ist Pflicht und nicht leer", () => {
    const { modell: _m, ...ohne } = modellNull;
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [ohne] }).success, false);
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, modell: "" }] }).success, false);
  });

  test("leere messMaschine wird abgelehnt", () => {
    assert.equal(BedarfSchema.safeParse({ ...leer, modelle: [{ ...modellNull, messMaschine: "" }] }).success, false);
  });

  test("Katalog gibt modelle mit aus", () => {
    const k = baueKatalog([modul({ ...leer, modelle: [modellGemessen] })]);
    assert.deepEqual(k[0].bedarf.modelle, [modellGemessen]);
  });

  test("Katalog ohne modelle: kein modelle-Feld erfunden", () => {
    const k = baueKatalog([modul(leer)]);
    assert.equal("modelle" in k[0].bedarf && k[0].bedarf.modelle !== undefined, false);
  });
});
