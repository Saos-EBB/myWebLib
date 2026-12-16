import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { aktiverEintrag, Navigation } from "./navigation.js";
import { RouterProvider } from "./react.js";
import { SpaRouter } from "./router.js";
import { fakeUmgebung } from "./testhilfe.js";

const nav = [{ label: "Start", pfad: "/" }, { label: "Blog", pfad: "/blog" }, { label: "Schreiben", pfad: "/blog/neu" }];

describe("Navigation", () => {
  test("aktiver Eintrag: genau oder längster Präfix, / nur genau", () => {
    assert.equal(aktiverEintrag(nav, "/"), 0);
    assert.equal(aktiverEintrag(nav, "/blog"), 1);
    assert.equal(aktiverEintrag(nav, "/blog/hallo"), 1);
    assert.equal(aktiverEintrag(nav, "/blog/neu"), 2);
    assert.equal(aktiverEintrag(nav, "/blogger"), -1);
    assert.equal(aktiverEintrag(nav, "/shop"), -1);
  });

  test("eine Liste mit aria-current", () => {
    const r = new SpaRouter([], fakeUmgebung("/blog/hallo"));
    const html = renderToString(<RouterProvider router={r}><Navigation eintraege={nav} /></RouterProvider>);
    assert.equal(html.match(/<nav /g)?.length, 1);
    assert.match(html, /aria-label="Hauptnavigation"/);
    assert.match(html, /<a href="\/blog" aria-current="page">Blog<\/a>/);
    assert.equal(html.match(/aria-current/g)?.length, 1);
  });

  test("Anker-Einträge sind einfache Links; ohne RouterProvider (Static Export) gilt das für alle", () => {
    const html = renderToString(<Navigation eintraege={[{ label: "Karte", pfad: "#karte" }, { label: "Impressum", pfad: "/dsgvo/impressum" }]} />);
    assert.match(html, /<a href="#karte">Karte<\/a>/);
    assert.match(html, /<a href="\/dsgvo\/impressum">Impressum<\/a>/);
    const r = new SpaRouter([], fakeUmgebung("/blog"));
    const mit = renderToString(<RouterProvider router={r}><Navigation eintraege={[{ label: "Karte", pfad: "#karte" }]} /></RouterProvider>);
    assert.match(mit, /<a href="#karte">Karte<\/a>/);
  });

  test("CSS nur mit Tokens: keine festen Farben", () => {
    for (const datei of ["navigation.css", "admin.css", "atome.css", "layout.css"]) {
      const css = readFileSync(new URL(`../css/${datei}`, import.meta.url), "utf8");
      assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, datei);
    }
  });
});
