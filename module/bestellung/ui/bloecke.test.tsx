// U-s2: Blöcke bestellung.kaufen und bestellung.zubehoer (Rendern mit react-dom/server, reine Funktionen).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { bloecke, Kaufen, kaufbar, preisDerWahl, startAuswahl, tokensFuer, waehleVariante, Zubehoer, type KatProdukt } from "./bloecke";

const tray: KatProdukt = {
  id: "11111111-1111-4111-8111-111111111111", slug: "tray", titel: "Tray <b>", preisCent: 3600, pfandCent: 600, waehrung: "EUR", lieferbar: true,
  optionen: [{ schluessel: "sorte", label: "Sorte", werte: [{ wert: "zirbe", label: "Zirbe", farbe: "#1f5a3a" }, { wert: "mix", label: "Mischtray" }] }],
  varianten: [
    { id: "22222222-2222-4222-8222-222222222222", label: "Tray · Zirbe", merkmale: { sorte: "zirbe" }, aufpreisCent: 0, preisCent: 3600, lieferbar: true },
    { id: "33333333-3333-4333-8333-333333333333", label: "Tray · Mischtray", merkmale: { sorte: "mix" }, aufpreisCent: 200, preisCent: 3800, lieferbar: false },
  ],
};
const teil: KatProdukt = { id: "44444444-4444-4444-8444-444444444444", slug: "akku", titel: "Akku", preisCent: 7900, pfandCent: null, waehrung: "EUR", lieferbar: true, optionen: [], varianten: [] };

describe("bestellung Blöcke: reine Funktionen", () => {
  test("Variante aus den Merkmalen; Startwahl = erste Werte; Preis der Wahl; kaufbar", () => {
    assert.deepEqual(startAuswahl(tray), { sorte: "zirbe" });
    assert.equal(waehleVariante(tray, { sorte: "mix" })?.preisCent, 3800);
    assert.equal(waehleVariante(tray, { sorte: "gibtsnicht" }), null);
    assert.equal(waehleVariante(teil, {}), null);
    assert.equal(preisDerWahl(tray, waehleVariante(tray, { sorte: "mix" })), 3800);
    assert.equal(preisDerWahl(teil, null), 7900);
    assert.equal(kaufbar(tray, waehleVariante(tray, { sorte: "zirbe" })), true);
    assert.equal(kaufbar(tray, waehleVariante(tray, { sorte: "mix" })), false, "Variante nicht lieferbar");
    assert.equal(kaufbar(tray, null), false, "Option ohne Variante");
    assert.equal(kaufbar(teil, null), true);
  });
  test("Tokens nur der gewählten Werte; Gefährliches fällt weg", () => {
    const werte = { "sorte.zirbe": { tokens: { bg: "#e6eedb", "text-soft": "#2c4636" } }, "sorte.mix": { tokens: { bg: "#fff" } }, "sorte.x": { tokens: { bg: "url(x)", "A;": "1" } } };
    assert.deepEqual(tokensFuer(werte, { sorte: "zirbe" }), { bg: "#e6eedb", "text-soft": "#2c4636" });
    assert.deepEqual(tokensFuer({ "sorte.a": { tokens: { accent: "#123456" } } }, { sorte: "a" }), { accent: "#123456", glow: "#123456" }, "glow folgt dem Akzent");
    assert.deepEqual(tokensFuer({ "sorte.a": { tokens: { accent: "#123456", glow: "#abcdef" } } }, { sorte: "a" }), { accent: "#123456", glow: "#abcdef" });
    assert.deepEqual(tokensFuer(werte, { sorte: "x" }), {});
    assert.deepEqual(tokensFuer(undefined, { sorte: "zirbe" }), {});
  });
});

describe("bestellung Blöcke: Rendern", () => {
  test("Registry: beide Typen mit Präfix bestellung", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["bestellung.kaufen", "bestellung.zubehoer"]);
  });
  test("Kaufen ohne Daten (SSR, ohne JS): Link auf /katalog/<slug> und Sprungziel", () => {
    const h = renderToStaticMarkup(<Kaufen daten={{ produkt: "tray", knopf: "Kaufen", sprung: { label: "Sorten ansehen", schritt: 2 } }} />);
    assert.match(h, /href="\/katalog\/tray"/);
    assert.match(h, /href="#story-2"/);
    assert.match(h, />Kaufen</);
  });
  test("Kaufen mit Daten: Chips, Farbtupfer, Pfand-Hinweis, Text zur Wahl, Titel escapt", () => {
    const h = renderToStaticMarkup(<Kaufen daten={{ produkt: "tray", werte: { "sorte.zirbe": { text: "Harzig und frisch" } } }} start={tray} speicher={null} />);
    assert.match(h, /Tray &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /role="radiogroup" aria-label="Sorte"/);
    assert.match(h, /aria-checked="true"[^>]*>.*Zirbe/);
    assert.match(h, /background:#1f5a3a|background:\s*#1f5a3a/);
    assert.match(h, /zzgl\.\s€\s6,00\sPfand/);
    assert.match(h, /Harzig und frisch/);
    assert.match(h, /36,00/);
    assert.match(h, />In den Warenkorb</);
  });
  test("Kaufen: nur die genannten Optionen; nicht lieferbare Variante sperrt den Knopf", () => {
    const zwei: KatProdukt = { ...tray, optionen: [...tray.optionen, { schluessel: "groesse", label: "Größe", werte: [{ wert: "s", label: "S" }] }] };
    const h = renderToStaticMarkup(<Kaufen daten={{ produkt: "tray", optionen: ["sorte"] }} start={zwei} speicher={null} />);
    assert.match(h, /aria-label="Sorte"/);
    assert.doesNotMatch(h, /aria-label="Größe"/);
    const aus = renderToStaticMarkup(<Kaufen daten={{ produkt: "akku" }} start={{ ...teil, lieferbar: false }} speicher={null} />);
    assert.match(aus, /disabled=""/);
    assert.match(aus, /Nicht lieferbar/);
  });
  test("Zubehör: Produkt mit einfachen Varianten (ohne Optionen) führt zur Produktseite statt ohne Wahl in den Korb", () => {
    const flach: KatProdukt = { ...teil, slug: "top", titel: "Top", varianten: [{ id: "55555555-5555-4555-8555-555555555555", label: "S", merkmale: {}, aufpreisCent: 0, preisCent: 7900, lieferbar: true }] };
    const h = renderToStaticMarkup(<Zubehoer daten={{ produkte: ["top"] }} start={[flach]} speicher={null} />);
    assert.match(h, /href="\/katalog\/top">Auswählen/);
    assert.doesNotMatch(h, /<button/);
  });
  test("Zubehör: Preis, Knopf je Teil, Auswahl-Link bei Produkten mit Optionen", () => {
    const h = renderToStaticMarkup(<Zubehoer daten={{ titel: "Ersatzteile", produkte: ["akku", "tray"] }} start={[teil, tray]} speicher={null} />);
    assert.match(h, /Ersatzteile/);
    assert.match(h, /Akku/);
    assert.match(h, /79,00/);
    assert.match(h, /href="\/katalog\/tray"/);
    const ohne = renderToStaticMarkup(<Zubehoer daten={{ produkte: ["akku"] }} />);
    assert.match(ohne, /href="\/katalog\/akku"/);
  });
});
