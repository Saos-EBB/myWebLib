import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ladeKernel, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import inhalte, { bloeckeSchema, suchtext } from "./index";

const parse = (b: unknown[]) => bloeckeSchema().parse(b);

describe("inhalte: suchtext", () => {
  test("je Block-Typ nur Lesetext, keine Pfade/Preise/Codes", () => {
    const t = suchtext(parse([
      { typ: "inhalte.text", daten: { titel: "Über uns", text: "Seit 1998 am Platz." } },
      { typ: "inhalte.bild", daten: { src: "/bilder/ofen.webp", alt: "Holzofen", beschriftung: "Unser Ofen" } },
      { typ: "inhalte.galerie", daten: { titel: "Garten", bilder: [{ src: "/a.webp", alt: "Tisch" }] } },
      { typ: "inhalte.fakten", daten: { eintraege: [{ label: "Gewicht", wert: "410 g" }] } },
      { typ: "inhalte.speisekarte", daten: { titel: "Karte", allergene: [{ code: "A", label: "Gluten" }], kategorien: [{ titel: "Pizza", gerichte: [{ name: "Margherita", text: "Tomate", preisCent: 900, tags: ["vegetarisch"], allergene: ["A"] }] }] } },
      { typ: "inhalte.buehne3d", daten: { szene: "hocker", label: "Hocker, 3D", schritte: [{ titel: "Ein Hocker.", hinweis: "Versand in 2 Tagen", liste: ["Eiche"], fakten: [{ label: "Höhe", wert: "45 cm" }] }] } },
    ]));
    for (const w of ["Über uns", "Seit 1998", "Holzofen", "Unser Ofen", "Garten", "Tisch", "Gewicht", "410 g", "Gluten", "Pizza", "Margherita", "Tomate", "vegetarisch", "Hocker, 3D", "Ein Hocker.", "Versand in 2 Tagen", "Eiche", "Höhe", "45 cm"]) {
      assert.ok(t.includes(w), w);
    }
    for (const w of ["/bilder", "900", "hocker\n", "webp"]) assert.ok(!t.includes(w), w);
    assert.equal(suchtext([]), "");
  });

  test("Fotobühne: Überzeile, Titel, Text und Bildbeschreibungen", () => {
    const t = suchtext(parse([{ typ: "inhalte.fotobuehne", daten: { bilder: [{ src: "/a.webp", alt: "Holzofen" }], ueberzeile: "Pizzeria", titel: "Willkommen.", text: "Aus dem Ofen." } }]));
    assert.equal(t, "Pizzeria\nWillkommen.\nAus dem Ofen.\nHolzofen");
  });
});

describe("inhalte: Port suchindex gegen Postgres", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let ctx: ModulKontext<any>;
  const port = (ein: unknown) => inhalte.ports!.suchindex!.fn(inhalte.ports!.suchindex!.ein.parse(ein) as never, ctx) as Promise<{ eintraege: { refId: string; titel: string; text: string; pfad: string }[]; weiter: string | null }>;

  before(async () => {
    t = await testDb("inhalte_suchindex_test", ["inhalte"]);
    k = await ladeKernel({ manifeste: [inhalte], tenant: { module: { inhalte: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "inhalte")!.kontext;
    await ctx.db!.tx(null, async (c) => {
      const ins = (p: string, titel: string, v: boolean) => c.query(
        "INSERT INTO seiten (pfad, titel, beschreibung, bloecke, veroeffentlicht) VALUES ($1, $2, 'Beschreibung', $3, $4)",
        [p, titel, JSON.stringify([{ typ: "inhalte.text", daten: { text: `Text von ${p}` } }]), v]);
      await ins("start", "Start", true);
      await ins("entwurf", "Entwurf", false);
      for (let i = 0; i < 205; i++) await ins(`s${String(i).padStart(3, "0")}`, `Seite ${i}`, true);
    });
  });
  after(async () => {
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("mit id: eine veröffentlichte Seite; Entwurf und Unbekanntes → []", async () => {
    const r = await port({ id: "start" });
    assert.deepEqual(r.eintraege.map((e) => [e.refId, e.pfad, e.titel]), [["start", "/start", "Start"]]);
    assert.match(r.eintraege[0]!.text, /Beschreibung\nText von start/);
    assert.equal(r.weiter, null);
    assert.deepEqual((await port({ id: "entwurf" })).eintraege, []);
    assert.deepEqual((await port({ id: "gibtsnicht" })).eintraege, []);
  });

  test("ohne id: seitenweise, nur Veröffentlichtes, alle genau einmal", async () => {
    const alle: string[] = [];
    let nach: string | undefined;
    let seiten = 0;
    do {
      const r = await port(nach ? { nach } : {});
      alle.push(...r.eintraege.map((e) => e.refId));
      nach = r.weiter ?? undefined;
      seiten++;
    } while (nach);
    assert.equal(seiten, 2);
    assert.equal(alle.length, 206);
    assert.equal(new Set(alle).size, 206);
    assert.ok(!alle.includes("entwurf"));
  });

  test("fremdes Feld in der Eingabe wird abgelehnt", () => {
    assert.throws(() => inhalte.ports!.suchindex!.ein.parse({ id: "start", x: 1 }));
  });
});
