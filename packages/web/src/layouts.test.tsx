import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { ladeLayouts, StandardLayout, waehleLayout, type LayoutDef } from "./layouts.js";

const seitlich: LayoutDef = { name: "design.seitlich", titel: "Navigation links", rahmen: ({ navigation, children }) => <div className="seitlich"><aside>{navigation}</aside><main>{children}</main></div> };

describe("Layouts", () => {
  test("nur aktive Module, Name <modul>.<name>, Wahl aus tenant.json, unbekannt → Standard mit Meldung", async () => {
    const { registry, fehler } = await ladeLayouts({
      module: [{ name: "design", layouts: true }, { name: "blog" }],
      quellen: { design: async () => ({ layouts: [seitlich, { ...seitlich, name: "blog.fremd" }] }), blog: async () => { throw new Error("darf nicht laden"); } },
    });
    assert.deepEqual(fehler, ["Modul 'design': Layout-Typ 'blog.fremd' gehört nicht zum Modul"]);
    assert.equal(waehleLayout(registry, "design.seitlich").rahmen, seitlich.rahmen);
    assert.deepEqual(waehleLayout(registry, undefined), { rahmen: StandardLayout });
    const w = waehleLayout(registry, "design.weg");
    assert.equal(w.rahmen, StandardLayout);
    assert.match(w.fehler!, /Layout 'design.weg' gibt es im Build nicht/);
  });

  test("Rahmen bekommt Navigation und Inhalt", () => {
    const R = seitlich.rahmen;
    assert.equal(renderToString(<R navigation={<nav>N</nav>}><p>I</p></R>), '<div class="seitlich"><aside><nav>N</nav></aside><main><p>I</p></main></div>');
    assert.equal(renderToString(<StandardLayout navigation={<nav>N</nav>}><p>I</p></StandardLayout>), '<nav>N</nav><main class="mylib-layout-standard"><p>I</p></main>');
  });

  test("Kopf mit Marke und Navigation, Fuß mit Text und Links; ohne beide unverändert", () => {
    // React 19 setzt vor ein <img> ein <link rel="preload">; für den Vergleich weg.
    const h = renderToString(
      <StandardLayout navigation={<nav>N</nav>} kopf={{ name: "Lokal <1>", logo: "/logo.svg" }} fuss={{ text: "© Lokal", links: [{ label: "Impressum", pfad: "/dsgvo/impressum" }, { label: "Datenschutz", pfad: "/dsgvo/datenschutz" }] }}><p>I</p></StandardLayout>,
    ).replace(/^<link [^>]*\/>/, "");
    assert.match(h, /^<header class="mylib-kopf"><a class="mylib-marke" href="\/"><img src="\/logo\.svg" alt="" width="32" height="32"\/><span>Lokal &lt;1&gt;<\/span><\/a><nav>N<\/nav><\/header><main class="mylib-layout-standard"><p>I<\/p><\/main><footer class="mylib-fuss">/);
    assert.match(h, /<span class="mylib-fuss-text">© Lokal<\/span>/);
    assert.match(h, /<a href="\/dsgvo\/impressum">Impressum<\/a>.*<a href="\/dsgvo\/datenschutz">Datenschutz<\/a>/);
    assert.equal(renderToString(<StandardLayout navigation={<nav>N</nav>} kopf={{ name: "X" }}><p>I</p></StandardLayout>).includes("<img"), false);
  });
});
