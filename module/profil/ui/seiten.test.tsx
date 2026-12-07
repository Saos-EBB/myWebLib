import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { BearbeitenSeite, bildUrl, feldTitel, ProfilSeite, seiten, type Profil } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const anna: Profil = {
  id: "a", anzeigename: "Anna <A>", sichtbarkeit: "oeffentlich",
  bild: { id: "m", varianten: { gross: "/medien/m/gross", klein: "/medien/m/klein" } },
  felder: { ueber_mich: "Hallo\nWelt", leer: " " },
};

describe("profil: Seiten", () => {
  test("Pfade unter /profil, bearbeiten nur angemeldet, Ansicht öffentlich", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false, s.oeffentlich ?? false]), [
      ["/profil/bearbeiten", true, false],
      ["/profil/:id", false, true],
    ]);
  });

  test("bildUrl: klein bevorzugt, sonst erste, ohne Bild null", () => {
    assert.equal(bildUrl(anna), "/medien/m/klein");
    assert.equal(bildUrl({ bild: { id: "m", varianten: { x: "/medien/m/x" } } }), "/medien/m/x");
    assert.equal(bildUrl({ bild: null }), null);
    assert.equal(feldTitel("ueber_mich"), "Ueber mich");
  });

  test("Profil: Name escaped, Bild, leere Felder weg", () => {
    const h = renderToStaticMarkup(<ProfilSeite params={{ id: "a" }} api={api} start={anna} />);
    assert.match(h, /<h1>Anna &lt;A&gt;<\/h1>/);
    assert.match(h, /src="\/medien\/m\/klein"/);
    assert.match(h, /<dt>Ueber mich<\/dt><dd>Hallo\nWelt<\/dd>/);
    assert.doesNotMatch(h, /Leer/);
  });

  test("Profil nicht gefunden / lädt", () => {
    assert.match(renderToStaticMarkup(<ProfilSeite params={{ id: "a" }} api={api} start={null} />), /nicht gefunden/);
    assert.match(renderToStaticMarkup(<ProfilSeite params={{ id: "a" }} api={api} />), /aria-busy="true"/);
  });

  test("Bearbeiten: Werte vorbelegt, Bild-Bereich nur mit Profil", () => {
    const h = renderToStaticMarkup(<BearbeitenSeite api={api} start={anna} />);
    assert.match(h, /value="Anna &lt;A&gt;"/);
    assert.match(h, /checked="" value="oeffentlich"/);
    assert.match(h, /type="file"/);
    assert.match(h, /Bild entfernen/);
    const neu = renderToStaticMarkup(<BearbeitenSeite api={api} start={null} />);
    assert.doesNotMatch(neu, /type="file"/, "ohne Profil kein Bild (PUT /api/profil/bild braucht eins)");
    assert.match(neu, /checked="" value="angemeldet"/);
  });
});
