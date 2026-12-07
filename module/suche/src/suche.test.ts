import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import suche, { entferne, indexiere } from "./index";

describe("suche: Manifest", () => {
  test("gültig, lädt ohne DB, Strukturtest leer", async () => {
    assert.deepEqual(pruefeManifest(suche), []);
    await ladeKernel({ manifeste: [suche], tenant: { module: { suche: {} } }, env: {}, log: () => {} });
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

describe("suche gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<any>;
  const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
  const BERT = "2c8f5c1e-1111-4222-8333-444455556666";

  before(async () => {
    t = await testDb("suche_test", ["suche"]);
    k = await ladeKernel({ manifeste: [suche], tenant: { module: { suche: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "suche")!.kontext;
    const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
      anna: { id: ANNA, rechte: new Set(["board.lesen"]) },
      bert: { id: BERT, rechte: new Set() },
    };
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
    await ctx.db!.tx(null, async (c) => {
      await indexiere(c, { modul: "katalog", refId: "p1", titel: "Wollmütze Kiefernadel", text: "Handgestrickt aus Merino", pfad: "/katalog/p1", sichtbarkeit: "oeffentlich" });
      await indexiere(c, { modul: "katalog", refId: "p2", titel: "Socken 100% Wolle", text: "", pfad: "/katalog/p2", sichtbarkeit: "oeffentlich" });
      await indexiere(c, { modul: "board", refId: "b1", titel: "Interne Wollbestellung", text: "nur für Mitglieder", pfad: "/board/b1", sichtbarkeit: "board.lesen" });
      await indexiere(c, { modul: "notizen", refId: "n1", titel: "Annas Wollnotiz", text: "privat", pfad: "/notizen/n1", sichtbarkeit: "notizen.lesen", besitzer: ANNA });
      await indexiere(c, { modul: "notizen", refId: "n2", titel: "Berts Wollnotiz", text: "privat", pfad: "/notizen/n2", sichtbarkeit: "notizen.lesen", besitzer: BERT });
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
    return ((await r.json()).treffer as { id: string }[]).map((x) => x.id).sort();
  };

  test("smoke grün (pg_trgm ohne Superuser angelegt)", async () => {
    assert.equal((await k.smoke()).ok, true);
  });

  test("Treffer nur mit Leserecht: Gast öffentlich, mit Recht mehr, private nur der Besitzer", async () => {
    assert.deepEqual(await suchen("woll"), ["p1", "p2"]);
    assert.deepEqual(await suchen("woll", "bert"), ["n2", "p1", "p2"]);
    assert.deepEqual(await suchen("woll", "anna"), ["b1", "n1", "p1", "p2"]);
  });

  test("Teilwort, Groß/klein, Tippfehler; % und _ sind keine Platzhalter", async () => {
    assert.deepEqual(await suchen("MERINO"), ["p1"]);
    assert.deepEqual(await suchen("kiefernadl"), ["p1"]);
    assert.deepEqual(await suchen("100%"), ["p2"]);
    assert.deepEqual(await suchen("%%"), []);
    assert.deepEqual(await suchen("__"), []);
  });

  test("Eingabe: zu kurz, zu lang, fremder Parameter → 400", async () => {
    for (const q of ["q=a", `q=${"x".repeat(101)}`, "q=wolle&modul=board", ""]) {
      assert.equal((await fetch(`${basis}/api/suche?${q}`)).status, 400, q);
    }
  });

  test("indexiere ersetzt, entferne löscht; ungültige Einträge abgelehnt", async () => {
    await ctx.db!.tx(null, async (c) => {
      await indexiere(c, { modul: "katalog", refId: "p2", titel: "Socken Baumwolle", pfad: "/katalog/p2", sichtbarkeit: "oeffentlich" });
    });
    assert.deepEqual(await suchen("baumwolle"), ["p2"]);
    await ctx.db!.tx(null, (c) => entferne(c, "katalog", "p2"));
    assert.deepEqual(await suchen("socken"), []);
    await assert.rejects(ctx.db!.tx(null, (c) => indexiere(c, { modul: "x", refId: "1", titel: "a", pfad: "https://boese.example", sichtbarkeit: "oeffentlich" })));
    await assert.rejects(ctx.db!.tx(null, (c) => indexiere(c, { modul: "katalog", refId: "1", titel: "a", pfad: "//boese.example", sichtbarkeit: "oeffentlich" })));
    await assert.rejects(ctx.db!.tx(null, (c) => indexiere(c, { modul: "katalog", refId: "1", titel: "a", pfad: "/a", sichtbarkeit: "alle" })));
  });

  test("konto.geloescht entfernt die Einträge der Person, Export nur eigene", async () => {
    assert.deepEqual((await suche.export!(ANNA, ctx) as { ref_id: string }[]).map((r) => r.ref_id), ["n1"]);
    await suche.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    await suche.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    assert.deepEqual(await suche.export!(ANNA, ctx), []);
    assert.deepEqual(await suchen("woll", "anna"), ["b1", "p1"]);
    assert.deepEqual(await suchen("woll", "bert"), ["n2", "p1"]);
  });
});
