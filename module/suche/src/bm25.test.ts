import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import suche, { auszug, indexiere } from "./index";

describe("suche: BM25-Ranking gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<any>;
  const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";

  before(async () => {
    t = await testDb("suche_bm25_test", ["suche"]);
    k = await ladeKernel({ manifeste: [suche], tenant: { module: { suche: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "suche")!.kontext;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => req.headers["x-test"] === "anna" ? { id: ANNA, rechte: new Set<string>() } : null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const lang = "Wir stricken seit Jahren in den Bergen und die Täler liefern in alle Länder. ".repeat(20);
    await ctx.db!.tx(null, async (c) => {
      const e = (refId: string, titel: string, text: string, extra: object = {}) =>
        indexiere(c, { modul: "inhalte", refId, titel, text, pfad: `/${refId}`, sichtbarkeit: "oeffentlich", ...extra });
      await e("titel", "Alpaka Pullover", "Weich und warm");
      await e("langtext", "Unser Betrieb", `${lang} Alpaka`);
      await e("selten", "Zirbenkissen", "Duftet nach Zirbe, Pullover optional");
      await e("haeufig1", "Pullover Grau", "Pullover aus Wolle");
      await e("haeufig2", "Pullover Blau", "Pullover aus Wolle");
      await e("mütze", "Kiefernmütze", "Handgestrickte Mütze");
      await e("privat", "Geheimes Zirbenkissen", "Zirbenkissen privat", { sichtbarkeit: "notizen.lesen", besitzer: ANNA });
    });
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const suchen = async (q: string, wer?: string) => {
    const r = await fetch(`${basis}/api/suche?q=${encodeURIComponent(q)}`, { headers: wer ? { "x-test": wer } : {} });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()).treffer as { id: string; auszug: string }[];
  };
  const ids = async (q: string, wer?: string) => (await suchen(q, wer)).map((x) => x.id);

  test("Wort im Titel steht vor demselben Wort einmal im langen Text", async () => {
    const r = await ids("alpaka");
    assert.deepEqual(r.slice(0, 2), ["titel", "langtext"]);
  });

  test("seltenes Wort gewinnt gegen häufiges", async () => {
    // „zirbe“ steckt nur in einem Dokument, „pullover“ in vier: der Treffer mit dem seltenen Wort ist vorn.
    assert.equal((await ids("pullover zirbe"))[0], "selten");
  });

  test("Stammformen und Umlaute: Mützen findet Mütze, muetze auch", async () => {
    assert.deepEqual(await ids("Mützen"), ["mütze"]);
    assert.deepEqual(await ids("muetze"), ["mütze"]);
  });

  test("nur Stoppwörter: Trigramm-Rückfall, kein Fehler", async () => {
    assert.deepEqual(await ids("und die"), ["langtext"]);
    assert.deepEqual(await ids("zzzzqq"), []);
  });

  test("Term-Treffer in fremdem privatem Eintrag kommt nicht zurück; der Besitzer sieht ihn", async () => {
    assert.deepEqual(await ids("zirbenkissen"), ["selten"]);
    assert.deepEqual((await ids("zirbenkissen", "anna")).sort(), ["privat", "selten"]);
  });

  test("Tippfehler und Teilwort wie bisher", async () => {
    assert.ok((await ids("pulover")).includes("haeufig1"));
    assert.ok((await ids("strick")).includes("langtext"));
  });

  test("Auszug: Klartext um den Treffer, höchstens 160 Zeichen plus Auslassung", async () => {
    const [x] = await suchen("zirbe");
    assert.match(x!.auszug, /Zirbe/);
    const lang = (await suchen("alpaka")).find((y) => y.id === "langtext")!;
    assert.ok(lang.auszug.length <= 162);
    assert.match(lang.auszug, /Alpaka/);
  });

  test("auszug(): HTML bleibt Text, leerer Text → leer, ohne Treffer der Anfang", () => {
    assert.equal(auszug("<b>fett</b> und mehr", "fett"), "<b>fett</b> und mehr");
    assert.equal(auszug("   ", "x"), "");
    assert.equal(auszug("a ".repeat(200), "zzz").length, 161);
  });

  test("indexiere ersetzt die Terme (alte Wörter weg), smoke zählt terme", async () => {
    await ctx.db!.tx(null, (c) => indexiere(c, { modul: "inhalte", refId: "mütze", titel: "Schal", text: "Seide", pfad: "/m", sichtbarkeit: "oeffentlich" }));
    assert.deepEqual(await ids("Mützen"), []);
    assert.deepEqual(await ids("seide"), ["mütze"]);
    assert.equal((await k.smoke()).ok, true);
  });
});
