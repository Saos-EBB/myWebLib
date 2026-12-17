import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { KasseSeite, versandStart, type KorbPosition, type Vorschau } from "./seiten";

/** U-s3b: Versandart ohne Preis an der Kasse. */
const P = "00000000-0000-4000-8000-000000000001";
const korb: KorbPosition[] = [{ produktId: P, variantenId: null, menge: 1 }];
const api = (async () => ({})) as unknown as Api;
const vorschau = (versandarten: Vorschau["versandarten"]): Vorschau => ({
  waehrung: "EUR", warenwertCent: 1000, rabattCent: 0, rabattFehler: null, versandCent: 0, gesamtCent: 1000, versandarten,
  positionen: [{ produktId: P, variantenId: null, titel: "Tasse", variantenLabel: null, menge: 1, einzelpreisCent: 1000, summeCent: 1000 }],
});

describe("bestellung: Kasse mit Versandart ohne Preis", () => {
  test("Option ohne Preis ist disabled mit „Preis folgt“, Name escapt; Auswahl startet bei der ersten mit Preis", () => {
    const v = vorschau([{ id: "express", name: "Express <b>", preisCent: null }, { id: "normal", name: "Normal", preisCent: 500 }]);
    assert.equal(versandStart(v.versandarten), "normal");
    const h = renderToStaticMarkup(<KasseSeite params={{}} api={api} start={{ korb, vorschau: v }} />);
    assert.match(h, /<option[^>]*disabled[^>]*>Express &lt;b&gt; \(Preis folgt\)<\/option>|<option[^>]*value="express"[^>]*disabled/);
    assert.match(h, /Preis folgt/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /Normal \(/);
  });

  test("keine Versandart mit Preis: Startwert leer", () => {
    assert.equal(versandStart([{ id: "express", name: "Express", preisCent: null }]), "");
    assert.equal(versandStart([]), "");
  });

  test("keine Versandart mit Preis: Hinweis „noch nicht freigeschaltet“, kein Bestellformular", () => {
    const h = renderToStaticMarkup(<KasseSeite params={{}} api={api} start={{ korb, vorschau: vorschau([{ id: "express", name: "Express", preisCent: null }]) }} />);
    assert.match(h, /Bestellen ist hier noch nicht freigeschaltet\./);
    assert.doesNotMatch(h, /<form/);
  });
});
