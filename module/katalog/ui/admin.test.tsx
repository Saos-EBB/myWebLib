import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, alsBetrag, ImportFehlerListe, ImportSeite, ListeSeite, ProduktSeite, steuersatzAusFeld, zuCent, type Produkt } from "./admin";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const eintrag = { id: "p1", slug: "tasse", titel: "Tasse <b>", kategorie: "tassen", preisCent: 1250, waehrung: "EUR", aktiv: true, bestand: null, sku: "T-1" };
const produkt: Produkt = {
  ...eintrag, beschreibung: "Blau", steuersatz: 20,
  varianten: [{ id: "v1", sku: null, label: "groß", aufpreisCent: 250, bestand: 3, aktiv: true }],
  bilder: [{ id: "m1", varianten: { klein: "/medien/m1/klein" }, wartet: false }, { id: "m2", varianten: {}, wartet: true }],
};

describe("katalog: Admin-Seiten", () => {
  test("Pfade und Recht; feste Pfade vor :id", () => {
    assert.deepEqual(admin.map((s) => s.pfad), ["/admin/katalog", "/admin/katalog/neu", "/admin/katalog/import", "/admin/katalog/:id"]);
    assert.ok(admin.every((s) => s.recht === "katalog.bearbeiten"));
  });

  test("Geldbeträge: Komma oder Punkt, höchstens 2 Stellen", () => {
    assert.deepEqual(["12,50", "12.5", "7", " 3,99 "].map(zuCent), [1250, 1250, 700, 399]);
    assert.deepEqual(["", "abc", "1,234", "-1"].map(zuCent), [null, null, null, null]);
    assert.equal(alsBetrag(1250), "12,50");
  });

  test("Liste: Titel escapt, Preis, Status, Weiter nur mit Cursor", () => {
    const h = renderToStaticMarkup(<ListeSeite api={api} start={{ produkte: [eintrag, { ...eintrag, id: "p2", aktiv: false, bestand: 4 }], weiter: "abc" }} />);
    assert.match(h, /Tasse &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /12,50 EUR/);
    assert.match(h, /inaktiv/);
    assert.match(h, /unbegrenzt/);
    assert.match(h, /href="\/admin\/katalog\/p1"/);
    assert.match(h, />Weiter</);
    assert.doesNotMatch(renderToStaticMarkup(<ListeSeite api={api} start={{ produkte: [], weiter: null }} />), />Weiter</);
    assert.match(renderToStaticMarkup(<ListeSeite api={api} start={{ produkte: [], weiter: null }} />), /Keine Produkte/);
    assert.match(renderToStaticMarkup(<ListeSeite api={api} />), /aria-busy="true"/);
  });

  test("Produkt: Formular vorbelegt, Varianten, Bilder (wartend), SKU nur beim Anlegen", () => {
    const h = renderToStaticMarkup(<ProduktSeite params={{ id: "p1" }} api={api} start={produkt} />);
    assert.match(h, /value="Tasse &lt;b&gt;"/);
    assert.match(h, /value="12,50"/);
    assert.match(h, /groß/);
    assert.match(h, /src="\/medien\/m1\/klein"/);
    assert.match(h, /Wird verarbeitet/);
    assert.doesNotMatch(h, />SKU</);
    const neu = renderToStaticMarkup(<ProduktSeite params={{ id: "neu" }} api={api} />);
    assert.match(neu, />SKU</);
    assert.match(neu, /Neues Produkt/);
    assert.doesNotMatch(neu, /Varianten/, "Varianten und Bilder erst nach dem Anlegen");
  });

  test("Import: Fehlerliste mit Zeilen, Ergebnis, Übernehmen erst nach Prüfen", () => {
    const liste = renderToStaticMarkup(<ImportFehlerListe fehler={[{ zeile: 3, meldung: "Preis „12,345“ ist keine eindeutige Zahl" }, { zeile: 5, meldung: "x <i>" }]} />);
    assert.match(liste, /2 Fehler, nichts importiert/);
    assert.match(liste, /Zeile 3: Preis/);
    assert.match(liste, /x &lt;i&gt;/);
    const geprueft = renderToStaticMarkup(<ImportSeite start={{ ergebnis: { neu: 2, aktualisiert: 1, geschrieben: false } }} />);
    assert.match(geprueft, /Geprüft: 2 neu, 1 aktualisiert/);
    assert.match(geprueft, />Übernehmen</);
    const fertig = renderToStaticMarkup(<ImportSeite start={{ ergebnis: { neu: 2, aktualisiert: 1, geschrieben: true } }} />);
    assert.match(fertig, /Importiert: 2 neu/);
    assert.doesNotMatch(fertig, />Übernehmen</);
    assert.doesNotMatch(renderToStaticMarkup(<ImportSeite />), />Übernehmen</);
  });
});

describe("katalog: Steuersatz-Feld (U-s3b, Kleinunternehmer)", () => {
  test("leeres Feld sendet keinen Satz, sonst die Zahl, Unsinn ist NaN", () => {
    assert.equal(steuersatzAusFeld(""), undefined);
    assert.equal(steuersatzAusFeld("  "), undefined);
    assert.equal(steuersatzAusFeld("19"), 19);
    assert.equal(steuersatzAusFeld("7,5"), 7.5);
    assert.ok(Number.isNaN(steuersatzAusFeld("abc")));
  });
  test("Formular: Steuersatz nicht Pflicht, Hinweis auf Kleinunternehmer", () => {
    const h = renderToStaticMarkup(<ProduktSeite params={{ id: "neu" }} api={api} />);
    assert.match(h, /Steuersatz in %/);
    assert.match(h, /Kleinunternehmer/);
    assert.doesNotMatch(h, /<input[^>]*required[^>]*inputMode="decimal"[^>]*steuersatz|steuersatz[^>]*required/i);
  });
});
