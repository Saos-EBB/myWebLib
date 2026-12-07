import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BLOCK_TYPEN, bloeckeSchema } from "../src/bloecke";
import { bloecke } from "./bloecke";

/** Rendert einen Block so, wie er nach dem Speichern aussieht (Daten durch das zod-Schema). */
function zeige(typ: string, daten: unknown): string {
  const [b] = bloeckeSchema().parse([{ typ, daten }]);
  const def = bloecke.find((d) => d.typ === b!.typ)!;
  const Ansicht = def.ansicht;
  return renderToStaticMarkup(<Ansicht daten={b!.daten} />);
}

describe("inhalte: Block-Renderer", () => {
  test("für jeden Block-Typ des Backends genau ein Renderer, Präfix inhalte.", () => {
    assert.deepEqual(bloecke.map((b) => b.typ).sort(), [...BLOCK_TYPEN].sort());
  });

  test("Text: Absätze, Inhalt wird escaped", () => {
    assert.equal(
      zeige("inhalte.text", { titel: "Über <uns>", text: "Eins\n\nZwei <script>" }),
      '<section class="inhalte-text"><h2>Über &lt;uns&gt;</h2><p>Eins</p><p>Zwei &lt;script&gt;</p></section>',
    );
  });

  test("Bild und Galerie: alt, lazy, Beschriftung", () => {
    assert.equal(
      zeige("inhalte.bild", { src: "/b/ofen.webp", alt: "Holzofen", beschriftung: "Unser Ofen" }),
      '<figure class="inhalte-bild"><img src="/b/ofen.webp" alt="Holzofen" loading="lazy" decoding="async"/><figcaption>Unser Ofen</figcaption></figure>',
    );
    const g = zeige("inhalte.galerie", { bilder: [{ src: "/a.webp", alt: "A" }, { src: "/b.webp", alt: "" }] });
    assert.equal((g.match(/<li>/g) ?? []).length, 2);
    assert.match(g, /alt=""/, "dekoratives Bild behält leeres alt");
  });

  test("Speisekarte: Preise in Euro je Spalte, Allergene mit Legende", () => {
    const h = zeige("inhalte.speisekarte", {
      titel: "Karte", hinweis: "Preise inkl. MwSt.", allergene: [{ code: "A", label: "Gluten" }, { code: "G", label: "Milch" }],
      kategorien: [{ titel: "Pizza", spalten: ["klein", "groß"], gerichte: [{ name: "Margherita", preisCent: [900, 1250], allergene: ["A", "G"] }] }],
    });
    assert.match(h, /<span class="inhalte-unsichtbar">klein: <\/span>€\s9,00/);
    assert.match(h, /groß: <\/span>€\s12,50/);
    assert.match(h, /Allergene: <abbr title="Gluten">A<\/abbr>, <abbr title="Milch">G<\/abbr>/);
    assert.match(h, /<dt>G<\/dt><dd>Milch<\/dd>/);
    assert.match(h, /Preise inkl\. MwSt\./);
  });

  test("3D-Bühne: Canvas mit Label und Szenenname, Schritte lesbar ohne Szene", () => {
    const h = zeige("inhalte.buehne3d", { szene: "hocker", label: "Hocker, 3D", schritte: [{ ueberzeile: "Werkraum", titel: "Ein Hocker." }, { titel: "Eiche." }] });
    assert.match(h, /^<section class="inhalte-buehne" data-szene="hocker"><canvas class="inhalte-buehne-canvas" role="img" aria-label="Hocker, 3D"><\/canvas>/);
    assert.match(h, /<li data-schritt="0"><p class="inhalte-ueberzeile">Werkraum<\/p><h2>Ein Hocker\.<\/h2><\/li><li data-schritt="1"><h2>Eiche\.<\/h2><\/li>/);
  });
});
