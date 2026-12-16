import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { blaettere, Lightbox, wischRichtung } from "./lightbox";

const bilder = [{ src: "/a.webp", alt: "Tisch", beschriftung: "Gastgarten" }, { src: "/b.webp", alt: "Ofen" }, { src: "/c.webp", alt: "Tür" }];

describe("web-kit: Lightbox", () => {
  test("blaettere: Umlauf vorn und hinten, leere Liste bleibt 0", () => {
    assert.equal(blaettere(0, 3, -1), 2);
    assert.equal(blaettere(2, 3, 1), 0);
    assert.equal(blaettere(1, 3, 1), 2);
    assert.equal(blaettere(1, 3, -1), 0);
    assert.equal(blaettere(0, 0, 1), 0);
    assert.equal(blaettere(5, 3, 1), 0, "Index außerhalb wird eingefangen");
  });

  test("wischRichtung: ab 50 px und überwiegend waagerecht, sonst nichts", () => {
    assert.equal(wischRichtung(-80, 10), 1, "nach links wischen = weiter");
    assert.equal(wischRichtung(80, 10), -1);
    assert.equal(wischRichtung(-50, 0), 0, "genau 50 px zählt nicht");
    assert.equal(wischRichtung(-49, 0), 0);
    assert.equal(wischRichtung(-80, 60), 0, "nicht überwiegend waagerecht (1,5-fach)");
    assert.equal(wischRichtung(10, 200), 0, "senkrecht");
  });

  test("Render offen: Bild, Beschriftung (sonst alt), Knöpfe mit aria-label, Dialog-Titel", () => {
    const h = renderToStaticMarkup(<Lightbox bilder={bilder} index={0} offen beiSchliessen={() => {}} />);
    assert.match(h, /<img src="\/a\.webp" alt="Tisch"/);
    assert.match(h, /<figcaption>Gastgarten<\/figcaption>/);
    assert.match(h, /aria-label="Zurück"/);
    assert.match(h, /aria-label="Weiter"/);
    assert.match(h, /aria-label="Schließen"/);
    assert.match(h, /<h2[^>]*>Bildbetrachter<\/h2>/);
    const h2 = renderToStaticMarkup(<Lightbox bilder={bilder} index={1} offen beiSchliessen={() => {}} texte={{ schliessen: "Close", zurueck: "Back", weiter: "Next", titel: "Viewer" }} />);
    assert.match(h2, /<figcaption>Ofen<\/figcaption>/);
    assert.match(h2, /aria-label="Close"/);
    assert.match(h2, /Viewer/);
  });

  test("geschlossen: kein Bild geladen; aktiv=false (Config lightbox:false) oder keine Bilder: nichts", () => {
    assert.doesNotMatch(renderToStaticMarkup(<Lightbox bilder={bilder} index={0} offen={false} beiSchliessen={() => {}} />), /<img/);
    assert.equal(renderToStaticMarkup(<Lightbox bilder={bilder} index={0} offen beiSchliessen={() => {}} aktiv={false} />), "");
    assert.equal(renderToStaticMarkup(<Lightbox bilder={[]} index={0} offen beiSchliessen={() => {}} />), "");
  });
});
