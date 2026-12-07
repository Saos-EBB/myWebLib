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
});
