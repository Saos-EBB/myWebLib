// U-s2: Blöcke anderer Module im Schritt der 3D-Bühne rendern über die Registry im Kontext (kein Import zwischen Modulen).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BlockRegistryProvider, type BlockRegistry } from "@mylib/web";
import { bloecke } from "./bloecke";

const Fremd = ({ daten }: { daten: { produkt: string } }) => <a className="fremd" href={`/katalog/${daten.produkt}`}>Kaufen {daten.produkt}</a>;
const registry: BlockRegistry = new Map([["bestellung.kaufen", { typ: "bestellung.kaufen", titel: "Kaufen", ansicht: Fremd, modul: "bestellung" }]]);
const buehne = bloecke.find((b) => b.typ === "inhalte.buehne3d")!.ansicht;

describe("inhalte UI: fremde Blöcke und Anker", () => {
  test("Schritt mit Kaufen-Block rendert ihn über die Registry, Sprungziel <anker>-<n>", () => {
    const B = buehne;
    const h = renderToStaticMarkup(<BlockRegistryProvider registry={registry}><B anker="story" daten={{ szene: "x", label: "X", schritte: [{ titel: "Eins" }, { titel: "Zwei", bloecke: [{ typ: "bestellung.kaufen", daten: { produkt: "tray" } }] }] }} /></BlockRegistryProvider>);
    assert.match(h, /<li data-schritt="1" id="story-1"><h2>Zwei<\/h2><a class="fremd" href="\/katalog\/tray">Kaufen tray<\/a><\/li>/);
    assert.match(h, /<li data-schritt="0" id="story-0"/);
  });
  test("unbekannter fremder Typ (Modul inaktiv) fällt weg, der Schritt bleibt lesbar", () => {
    const B = buehne;
    const meldungen: string[] = [];
    const h = renderToStaticMarkup(<BlockRegistryProvider registry={new Map()}><B daten={{ szene: "x", label: "X", schritte: [{ titel: "Zwei", bloecke: [{ typ: "bestellung.kaufen", daten: { produkt: "tray" } }] }] }} /></BlockRegistryProvider>);
    void meldungen;
    assert.match(h, /<h2>Zwei<\/h2>/);
    assert.doesNotMatch(h, /Kaufen/);
  });
});
