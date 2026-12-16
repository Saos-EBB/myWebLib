import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import { bloecke } from "./bloecke";
import { frage, seiten, SuchSeite, TrefferListe, type Treffer } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const umgebung: Umgebung = {
  location: { pathname: "/suche", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const mitRouter = (n: React.ReactNode) => renderToStaticMarkup(<RouterProvider router={new SpaRouter([], umgebung)}>{n}</RouterProvider>);

const treffer: Treffer[] = [
  { modul: "inhalte", id: "karte", titel: "Speisekarte <b>", pfad: "/karte", auszug: "…frische <b>Zirbe</b> …" },
  { modul: "inhalte", id: "evil", titel: "Fremd", pfad: "//boese.example/x", auszug: "" },
];

describe("suche: Block und Seite", () => {
  test("Block suche.suchfeld: Formular mit role=search, Label, action=/suche, GET, Platzhalter", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["suche.suchfeld"]);
    const A = bloecke[0]!.ansicht;
    const h = renderToStaticMarkup(<A daten={{ platzhalter: "Was suchst du?" }} />);
    assert.match(h, /<form class="suche-formular" role="search" action="\/suche" method="get">/);
    assert.match(h, /<label[^>]*>Suche<\/label>/);
    assert.match(h, /name="q"/);
    assert.match(h, /placeholder="Was suchst du\?"/);
    assert.match(h, /type="submit"/);
    assert.doesNotMatch(renderToStaticMarkup(<A daten={{}} />), /placeholder/);
  });

  test("Seite /suche ist öffentlich", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich === true]), [["/suche", true]]);
  });

  test("Trefferliste: Links nur mit relativem Pfad, Titel und Auszug escaped, Modul als Zeile", () => {
    const h = mitRouter(<TrefferListe treffer={treffer} />);
    assert.match(h, /<ol class="suche-treffer">/);
    assert.match(h, /<a href="\/karte">Speisekarte &lt;b&gt;<\/a>/);
    assert.match(h, /<p class="suche-auszug">…frische &lt;b&gt;Zirbe&lt;\/b&gt; …<\/p>/);
    assert.doesNotMatch(h, /<b>/);
    assert.doesNotMatch(h, /href="\/\/boese/);
    assert.match(h, /<span>Fremd<\/span>/);
    assert.match(h, /<small class="suche-quelle">inhalte<\/small>/);
  });

  test("Zustände: keine Treffer, lädt, ohne Anfrage nur das Feld", () => {
    assert.match(mitRouter(<SuchSeite api={api} q="zzz" start={[]} />), /Keine Treffer\./);
    assert.match(mitRouter(<SuchSeite api={api} q="zirbe" />), /aria-busy="true"/);
    const leer = mitRouter(<SuchSeite api={api} q="" />);
    assert.match(leer, /role="search"/);
    assert.doesNotMatch(leer, /Keine Treffer|aria-busy/);
    assert.match(mitRouter(<SuchSeite api={api} q="zirbe" start={treffer} />), /value="zirbe"|zirbe/);
  });

  test("frage(): q aus der Adresse, getrimmt und begrenzt; ohne Browser leer", () => {
    assert.equal(frage("?q=%20zirbe%20"), "zirbe");
    assert.equal(frage(`?q=${"x".repeat(300)}`).length, 100);
    assert.equal(frage("?x=1"), "");
    assert.equal(frage(undefined), "");
  });
});
