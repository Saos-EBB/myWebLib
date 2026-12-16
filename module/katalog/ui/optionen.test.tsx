// U-s2: Optionen-Editor, Merkmal-Spalten und Pfand in der Produktseite der Verwaltung.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { optionenAlsText, optionenAusText, ProduktSeite, type Produkt } from "./admin";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const produkt: Produkt = {
  id: "p1", slug: "tray", titel: "Tray", kategorie: "k", preisCent: 3600, waehrung: "EUR", aktiv: true, bestand: null, sku: "T", beschreibung: "", steuersatz: 10,
  pfandCent: 600,
  optionen: [{ schluessel: "sorte", label: "Sorte", werte: [{ wert: "zirbe", label: "Zirbe", farbe: "#1f5a3a" }, { wert: "mix", label: "Mix" }] }],
  varianten: [{ id: "v1", sku: "t-zirbe", label: "Tray · Zirbe", aufpreisCent: 0, bestand: null, aktiv: true, merkmale: { sorte: "zirbe" } }],
  bilder: [],
};

describe("katalog Admin: Optionen und Pfand", () => {
  test("Text ↔ Optionen: Runde hin und zurück, Formatfehler werfen", () => {
    const text = optionenAlsText(produkt.optionen);
    assert.equal(text, "sorte | Sorte | zirbe=Zirbe=#1f5a3a, mix=Mix");
    assert.deepEqual(optionenAusText(text), produkt.optionen);
    assert.deepEqual(optionenAusText("  \n"), []);
    assert.throws(() => optionenAusText("sorte | Sorte"), /erwartet/);
    assert.throws(() => optionenAusText("sorte | Sorte | zirbe"), /wert=Label/);
  });
  test("Produktseite: Pfand und Optionen vorbelegt, Merkmal-Spalte, Auswahl je Option bei neuer Variante", () => {
    const h = renderToStaticMarkup(<ProduktSeite params={{ id: "p1" }} api={api} start={produkt} />);
    assert.match(h, /value="6,00"/);
    assert.match(h, /sorte \| Sorte \| zirbe=Zirbe=#1f5a3a, mix=Mix/);
    assert.match(h, /<th scope="col">Sorte<\/th>/);
    assert.match(h, /<td>Zirbe<\/td>/);
    assert.match(h, /<select id="katalog-m-sorte"/);
  });
});
