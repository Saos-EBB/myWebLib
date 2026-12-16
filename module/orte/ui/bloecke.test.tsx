import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { bloecke, OrtAuswahl } from "./bloecke";
import { MIN_ZEICHEN, START, schritt, sucheOrte, type Ort } from "./combobox";

const LINZ: Ort = { id: 7, name: "Linz", land: "Austria", region: "Oberösterreich" };
const WELS: Ort = { id: 9, name: "Wels", land: "Austria", region: null };

/** Fake-API: merkt sich Pfad und Query, liefert feste Treffer. */
function fakeApi(treffer: Ort[]) {
  const aufrufe: { pfad: string; query?: Record<string, unknown>; signal?: AbortSignal }[] = [];
  const api = (async (pfad: string, a?: { query?: Record<string, unknown>; signal?: AbortSignal }) => { aufrufe.push({ pfad, query: a?.query, signal: a?.signal }); return treffer; }) as unknown as Api;
  return { api, aufrufe };
}

describe("orte: Block orte.auswahl", () => {
  test("ein Block, Typ mit Präfix orte., Ansicht rendert Beschriftung, Combobox und verstecktes Feld", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["orte.auswahl"]);
    const Ansicht = bloecke[0]!.ansicht;
    const h = renderToStaticMarkup(<Ansicht daten={{ name: "ortId", beschriftung: "Wohnort <Stadt>" }} />);
    assert.match(h, /<label[^>]*>Wohnort &lt;Stadt&gt;<\/label>/);
    assert.match(h, /role="combobox"/);
    assert.match(h, /aria-expanded="false"/);
    assert.match(h, /aria-autocomplete="list"/);
    assert.match(h, /<input type="hidden" name="ortId" value=""\/>/);
    assert.match(h, /role="listbox"/);
  });

  test("Vorbelegung: Ort und versteckter Wert", () => {
    const h = renderToStaticMarkup(<OrtAuswahl daten={{ name: "ort" }} start={LINZ} />);
    assert.match(h, /name="ort" value="7"/);
    assert.match(h, /value="Linz, Oberösterreich"/);
  });
});

describe("orte: Suchfeld-Verhalten", () => {
  test("Suche erst ab 2 Zeichen, mit land und Abbruch-Signal", async () => {
    assert.equal(MIN_ZEICHEN, 2);
    const { api, aufrufe } = fakeApi([LINZ]);
    assert.deepEqual(await sucheOrte(api, "L", undefined, undefined), []);
    assert.deepEqual(await sucheOrte(api, " L ", undefined, undefined), []);
    assert.equal(aufrufe.length, 0);
    const ab = new AbortController();
    assert.deepEqual(await sucheOrte(api, "Li", "Austria", ab.signal), [LINZ]);
    assert.deepEqual(aufrufe, [{ pfad: "/api/orte/suche", query: { q: "Li", land: "Austria" }, signal: ab.signal }]);
  });

  test("Pfeil runter + Enter wählt, Wert wird gesetzt; Escape schließt; Tippen löscht die Wahl", () => {
    let z = schritt(START, { art: "tippen", text: "Li" });
    assert.equal(z.gewaehlt, null);
    z = schritt(z, { art: "treffer", treffer: [LINZ, WELS] });
    assert.equal(z.offen, true);
    assert.equal(z.aktiv, -1);
    z = schritt(z, { art: "taste", taste: "ArrowDown" });
    assert.equal(z.aktiv, 0);
    z = schritt(z, { art: "taste", taste: "ArrowDown" });
    assert.equal(z.aktiv, 1);
    z = schritt(z, { art: "taste", taste: "ArrowDown" });
    assert.equal(z.aktiv, 0, "springt rundherum");
    z = schritt(z, { art: "taste", taste: "ArrowUp" });
    assert.equal(z.aktiv, 1);
    z = schritt(z, { art: "taste", taste: "ArrowUp" });
    z = schritt(z, { art: "taste", taste: "Enter" });
    assert.deepEqual(z.gewaehlt, LINZ);
    assert.equal(z.text, "Linz, Oberösterreich");
    assert.equal(z.offen, false);
    z = schritt(z, { art: "tippen", text: "Linzx" });
    assert.equal(z.gewaehlt, null);

    let e = schritt(schritt(START, { art: "tippen", text: "Li" }), { art: "treffer", treffer: [LINZ] });
    e = schritt(e, { art: "taste", taste: "Escape" });
    assert.equal(e.offen, false);
    assert.equal(e.gewaehlt, null);
    e = schritt(e, { art: "taste", taste: "Enter" });
    assert.equal(e.gewaehlt, null, "Enter ohne aktiven Eintrag wählt nichts");
    e = schritt(e, { art: "taste", taste: "ArrowDown" });
    assert.equal(e.offen, true, "Pfeil runter öffnet die Liste wieder");
    assert.equal(e.aktiv, 0);
  });

  test("keine Treffer oder zu kurzer Text → Liste zu", () => {
    assert.equal(schritt(schritt(START, { art: "tippen", text: "Zz" }), { art: "treffer", treffer: [] }).offen, false);
    assert.equal(schritt(schritt(START, { art: "tippen", text: "Li" }), { art: "tippen", text: "L" }).treffer.length, 0);
  });
});
