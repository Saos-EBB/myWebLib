import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bloeckeSchema } from "./bloecke";
import { seiteAusClient } from "./aus-client";
import { S1_TESTBUDE, S2_TESTTOPF } from "./aus-client.fixtures";

describe("inhalte Schritt 4: client.json → Seiten-Daten (neutrale Fixtures, U-loeschen)", () => {
  test("S1-Fixture: Story als 3D-Bühne, Kontakt als Fakten, Schluss als Text; Ergebnis besteht das Speicher-Schema", () => {
    const c = S1_TESTBUDE;
    const { seite, ausgelassen } = seiteAusClient(c);
    assert.deepEqual(bloeckeSchema().parse(seite.bloecke), seite.bloecke);
    assert.deepEqual(seite.bloecke.map((b) => b.typ), ["inhalte.buehne3d", "inhalte.fakten", "inhalte.text"]);
    const b = seite.bloecke[0]!.daten as { szene: string; label: string; schritte: { titel: string; hinweis?: string; liste?: string[]; fakten?: unknown[] }[] };
    assert.equal(b.szene, "testbude");
    assert.equal(b.label, c.page.sceneLabel);
    assert.equal(b.schritte.length, c.page.steps.length);
    assert.deepEqual(b.schritte.map((s) => [!!s.hinweis, !!s.liste, !!s.fakten]), [[true, false, false], [false, true, false], [false, false, true]]);
    assert.deepEqual(seite.bloecke[1]!.daten, { titel: "Kontakt", eintraege: c.page.specs!.items.map((p) => ({ label: p.label, wert: p.value })) });
    assert.equal(seite.titel, c.meta.title);
    assert.equal(seite.veroeffentlicht, false);
    assert.deepEqual(ausgelassen, ["page.footer: Fußzeile (Layout)"]);
  });

  test("S2-Fixture: Kaufen/Optionen fallen weg und werden gemeldet, Text im Schritt bleibt", () => {
    const { seite, ausgelassen } = seiteAusClient(S2_TESTTOPF);
    assert.deepEqual(bloeckeSchema().parse(seite.bloecke), seite.bloecke);
    assert.deepEqual(ausgelassen, [
      "Schritt 1: Block 'buy'", "Schritt 4: Block 'options'", "Schritt 4: Block 'buy'",
      "page.product: Produkt (katalog)", "page.footer: Fußzeile (Layout)",
    ]);
    const s2 = (seite.bloecke[0]!.daten as { schritte: { text?: string; liste?: string[] }[] }).schritte[1]!;
    assert.equal(s2.liste!.length, 3);
    assert.match(s2.text!, /zwölf Rippen spiralförmig/);
  });
});
