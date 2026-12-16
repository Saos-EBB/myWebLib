import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ladeKernel, modulImporte, pruefeManifest } from "@mylib/kernel";
import { admin, testDb, TEST_PG } from "@mylib/kernel/dist/testdb";
import webKit, { leseWebKitConfig } from "./index";

describe("web-kit", () => {
  test("Manifest gültig, kein Import aus anderen Modulen", () => {
    assert.deepEqual(pruefeManifest(webKit), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });

  test("lädt mit leeren Routen und daten: keine; Config mit Standardwerten, Tippfehler bricht ab", async () => {
    const k = await ladeKernel({ manifeste: [webKit], tenant: { module: { "web-kit": {} } }, log: () => {} });
    const m = k.module.find((x) => x.manifest.name === "web-kit")!;
    assert.deepEqual(m.kontext.config, { consent: true, motion: true, lightbox: true, scroll: true });
    assert.equal(k.ablaufplan.markdown.includes("web-kit"), true);
    assert.equal((await k.smoke()).ok, true);
    await k.stoppen();
    await assert.rejects(ladeKernel({ manifeste: [webKit], tenant: { module: { "web-kit": { lightbx: false } } }, log: () => {} }), /web-kit/);
  });

  test("live, keine Daten; leseWebKitConfig: Standard, Teilwerte, Tippfehler und falsche Typen werfen", () => {
    assert.equal(webKit.status, "live");
    assert.equal(webKit.daten, "keine");
    assert.deepEqual(leseWebKitConfig({}), { consent: true, motion: true, lightbox: true, scroll: true });
    assert.deepEqual(leseWebKitConfig({ motion: false }), { consent: true, motion: false, lightbox: true, scroll: true });
    assert.throws(() => leseWebKitConfig({ lightbx: false }));
    assert.throws(() => leseWebKitConfig({ motion: "nein" }));
    assert.deepEqual(leseWebKitConfig(undefined), { consent: true, motion: true, lightbox: true, scroll: true }, "Modul ohne Eintrag im Mandanten: Standard");
    assert.throws(() => leseWebKitConfig(null));
  });

  test("gegen Postgres: Schema web_kit ohne Tabellen, smoke grün", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, async () => {
    const t = await testDb("modul_web_kit_test", ["konto", "dsgvo", "web_kit"]);
    try {
      const k = await ladeKernel({ manifeste: [webKit], tenant: { module: { "web-kit": { motion: false } } }, db: t.db, queue: false, log: () => {} });
      try {
        assert.equal((await k.smoke()).ok, true);
        const schema = await admin("SELECT count(*)::int AS n FROM information_schema.schemata WHERE schema_name = 'web_kit'", "modul_web_kit_test");
        assert.equal(schema.rows[0].n, 1);
        const tabellen = await admin("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'web_kit'", "modul_web_kit_test");
        assert.equal(tabellen.rows[0].n, 0);
      } finally {
        await k.stoppen();
      }
    } finally {
      await t.abraeumen();
    }
  });
});
