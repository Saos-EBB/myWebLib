import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { Bloecke, BlockRegistryProvider, ladeBloecke, type BlockDef } from "./bloecke.js";
import { quellenAusGlob } from "./seiten.js";

const text: BlockDef<{ text: string }> = { typ: "inhalte.text", titel: "Text", ansicht: ({ daten }) => <p>{daten.text}</p> };
const bild: BlockDef<{ alt: string }> = { typ: "inhalte.bild", titel: "Bild", ansicht: ({ daten }) => <img alt={daten.alt} /> };
let shopGeladen = 0;

describe("Block-Registry", () => {
  test("nur aktive Module, Typ <modul>.<name>, kein Typ doppelt, fremdes Präfix abgelehnt", async () => {
    shopGeladen = 0;
    const { registry, fehler } = await ladeBloecke({
      module: [{ name: "inhalte", bloecke: true }, { name: "kalender", bloecke: true }, { name: "kaputt", bloecke: true }, { name: "ohne" }],
      quellen: {
        inhalte: async () => ({ bloecke: [text, bild, { ...text }, { ...text, typ: "shop.text" }, { ...text, typ: "Inhalte.X" }] }),
        kaputt: async () => { throw new Error("weg"); },
        shop: async () => { shopGeladen++; return { bloecke: [] }; },
      },
    });
    assert.equal(shopGeladen, 0);
    assert.deepEqual([...registry.keys()], ["inhalte.text", "inhalte.bild"]);
    assert.deepEqual(fehler, [
      "Modul 'kalender': Block-Datei fehlt im Build",
      "Modul 'kaputt': Block-Datei lädt nicht (weg)",
      "Modul 'inhalte': Block-Typ 'inhalte.text' doppelt",
      "Modul 'inhalte': Block-Typ 'shop.text' gehört nicht zum Modul",
      "Modul 'inhalte': Block-Typ 'Inhalte.X' ungültig (erwartet <modul>.<name>)",
    ]);
  });

  test("Renderer: Reihenfolge, unbekannt und nicht erlaubt fallen weg mit Meldung", async () => {
    const { registry } = await ladeBloecke({ module: [{ name: "inhalte", bloecke: true }], quellen: { inhalte: async () => ({ bloecke: [text, bild] }) } });
    const probleme: string[] = [];
    const liste = [{ typ: "inhalte.text", daten: { text: "Hallo" } }, { typ: "shop.banner", daten: {} }, { typ: "inhalte.bild", daten: { alt: "Logo" } }];
    assert.equal(renderToString(<Bloecke liste={liste} registry={registry} beiProblem={(m) => probleme.push(m)} />), '<p>Hallo</p><img alt="Logo"/>');
    assert.equal(renderToString(<Bloecke liste={liste} registry={registry} erlaubt={["inhalte.text"]} beiProblem={(m) => probleme.push(m)} />), "<p>Hallo</p>");
    assert.equal(renderToString(<BlockRegistryProvider registry={registry}><Bloecke liste={liste.slice(0, 1)} /></BlockRegistryProvider>), "<p>Hallo</p>", "Registry aus dem Kontext");
    assert.deepEqual(probleme, ["Block 1: Typ 'shop.banner' unbekannt", "Block 1: Typ 'shop.banner' unbekannt", "Block 2: Typ 'inhalte.bild' nicht erlaubt"]);
  });

  test("Glob für bloecke.tsx", () => {
    assert.deepEqual(Object.keys(quellenAusGlob({ "/module/inhalte/ui/bloecke.tsx": async () => ({}) }, "bloecke")), ["inhalte"]);
  });
});
