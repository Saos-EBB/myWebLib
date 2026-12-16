import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { leseCsv, preisZuCent, prozent, wahrheit } from "./csv";
import { pruefeCsv } from "./index";

describe("katalog: CSV lesen", () => {
  test("BOM, Semikolon aus der Kopfzeile, Anführungszeichen, Zeilenumbruch im Feld, CRLF, Leerzeilen mit Zeilennummern", () => {
    const r = leseCsv('﻿sku;titel\r\nA1;"Tasse; groß"\r\n\r\nA2;"Zeile 1\nZeile ""2"""\r\n;;\r\nA3;x');
    assert.deepEqual(r, [
      { zeile: 1, felder: ["sku", "titel"] },
      { zeile: 2, felder: ["A1", "Tasse; groß"] },
      { zeile: 4, felder: ["A2", 'Zeile 1\nZeile "2"'] },
      { zeile: 7, felder: ["A3", "x"] },
    ]);
  });

  test("Komma als Trenner, wenn die Kopfzeile mehr Kommas hat", () => {
    assert.deepEqual(leseCsv("a,b\n1,2"), [{ zeile: 1, felder: ["a", "b"] }, { zeile: 2, felder: ["1", "2"] }]);
  });

  test("Preis: Komma/Punkt/Tausender/€, mehrdeutig oder falsch → null", () => {
    assert.deepEqual(["39,90", "39.90", "1.234,50 €", "12", "1,5"].map(preisZuCent), [3990, 3990, 123450, 1200, 150]);
    assert.deepEqual(["12,345", "", "abc", "-5", "1e3", "12,3,4"].map(preisZuCent), [null, null, null, null, null, null]);
  });

  test("Prozent und ja/nein", () => {
    assert.deepEqual(["19", "7 %", "5,5", "0"].map(prozent), [19, 7, 5.5, 0]);
    assert.deepEqual(["", "abc", "101,555", "-1"].map(prozent), [null, null, null, null]);
    assert.deepEqual(["ja", "X", "1", "nein", "0", "vielleicht", ""].map(wahrheit), [true, true, true, false, false, undefined, undefined]);
  });

  test("pruefeCsv: Fehler mit Zeilennummer, Steuersatz aus der Liste, Duplikate, Spalten", () => {
    const sa = [0, 10, 20];
    const ok = pruefeCsv("sku;titel;kategorie;preis;steuersatz\nA1;Tasse;Tasse;12,50;20", sa);
    assert.deepEqual(ok.fehler, []);
    assert.equal(ok.zeilen[0]!.w.slug, "a1");
    assert.equal(ok.zeilen[0]!.w.kategorie, "tasse");
    const schlecht = pruefeCsv("sku;titel;kategorie;preis;steuersatz\nA1;Tasse;t;12,345;20\nA2;Tasse;t;10;19\nA1;Doppelt;t;10;20\nA4;T;t;10;20\nA5;Tasse;t;10;20;extra", sa);
    assert.deepEqual(schlecht.fehler.map((f) => f.zeile), [2, 3, 4, 5, 6]);
    assert.match(schlecht.fehler[2]!.meldung, /A1 steht schon in Zeile/);
    assert.match(pruefeCsv("sku;titel\nA;B", sa).fehler[0]!.meldung, /Spalten fehlen/);
    assert.match(pruefeCsv("sku;titel;kategorie;preis;steuersatz;farbe\nA;B;c;1;0;x", sa).fehler[0]!.meldung, /Unbekannte Spalten: farbe/);
    assert.match(pruefeCsv("", sa).fehler[0]!.meldung, /leer/);
    const viele = "sku;titel;kategorie;preis;steuersatz\n" + Array.from({ length: 2001 }, (_, i) => `S${i};Titel;k;1;0`).join("\n");
    assert.match(pruefeCsv(viele, sa).fehler[0]!.meldung, /Höchstens 2000/);
  });
});
