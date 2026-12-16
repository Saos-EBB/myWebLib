import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { filtereKarte } from "./karte-filter";

const KARTE = [
  { gerichte: [{ tags: ["vegetarisch"], allergene: ["A"] }, { allergene: ["C", "D"] }, { tags: ["vegan"], allergene: [] }] },
  { gerichte: [{ tags: ["vegetarisch", "scharf"], allergene: ["G"] }, { tags: ["vegetarisch"] }] },
];
const ohne = { merkmale: [], ohneAllergene: [] };

describe("filtereKarte", () => {
  test("ohne Auswahl ist alles sichtbar", () => {
    const t = filtereKarte(KARTE, ohne);
    assert.equal(t.anzahl, 5);
    assert.equal(t.gesamt, 5);
    assert.deepEqual(t.kategorien, [{ kategorie: 0, gerichte: [0, 1, 2] }, { kategorie: 1, gerichte: [0, 1] }]);
  });
  test("Kategorie: nur diese", () => {
    assert.deepEqual(filtereKarte(KARTE, { ...ohne, kategorie: 1 }).kategorien.map((k) => k.kategorie), [1]);
  });
  test("mehrere Merkmale: alle müssen passen", () => {
    const t = filtereKarte(KARTE, { ...ohne, merkmale: ["vegetarisch", "scharf"] });
    assert.deepEqual(t.kategorien, [{ kategorie: 1, gerichte: [0] }]);
    assert.equal(filtereKarte(KARTE, { ...ohne, merkmale: ["vegetarisch"] }).anzahl, 3);
  });
  test("ohne Allergen: Treffer mit dem Allergen fallen weg", () => {
    const t = filtereKarte(KARTE, { ...ohne, ohneAllergene: ["A"] });
    assert.deepEqual(t.kategorien, [{ kategorie: 0, gerichte: [1, 2] }, { kategorie: 1, gerichte: [0] }]);
  });
  test("Gericht ohne Allergen-Angabe fällt beim Allergen-Filter weg, [] (keine) bleibt", () => {
    const t = filtereKarte(KARTE, { ...ohne, ohneAllergene: ["Z"] });
    assert.deepEqual(t.kategorien.flatMap((k) => k.gerichte.map((g) => `${k.kategorie}:${g}`)), ["0:0", "0:1", "0:2", "1:0"]);
  });
  test("Kombination und leeres Ergebnis", () => {
    assert.equal(filtereKarte(KARTE, { kategorie: 0, merkmale: ["scharf"], ohneAllergene: [] }).anzahl, 0);
  });
});
