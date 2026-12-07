import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { erstelleHost } from "./http/host";
import { KernelStartFehler, ladeKernel } from "./kernel";
import type { ModulManifest } from "./manifest";
import { formatiere, woerterbuch } from "./texte";

const kontakt = (texte: ModulManifest["texte"]): ModulManifest<any> => ({
  name: "kontakt", version: "0.1.0", zweck: "Kontakt.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {}, texte,
});
const DE = { danke: "Danke, {name}!", titel: "Kontakt" };
const EN = { danke: "Thanks, {name}!", titel: "Contact" };

describe("Texte (k12)", () => {
  test("ctx.text: Grundsprache, andere Sprache, Mandant überschreibt, Platzhalter eingesetzt", async () => {
    const k = await ladeKernel({
      manifeste: [kontakt({ de: DE, en: EN })], log: () => {},
      tenant: { module: { kontakt: {} }, sprachen: ["de", "en"], texte: { de: { "kontakt.titel": "Schreib uns" } } },
    });
    const ctx = k.module.find((m) => m.manifest.name === "kontakt")!.kontext;
    assert.equal(ctx.text("danke", { name: "Eva" }), "Danke, Eva!");
    assert.equal(ctx.text("danke", { name: "Eva" }, "en"), "Thanks, Eva!");
    assert.equal(ctx.text("titel"), "Schreib uns");
    assert.throws(() => ctx.text("gibtsnicht"), /Text 'gibtsnicht' in Sprache 'de' gibt es nicht/);
    assert.throws(() => ctx.text("danke"), /Platzhalter \{name\} ohne Wert/);
    assert.deepEqual(k.texte.woerterbuecher.en, { "kontakt.danke": "Thanks, {name}!", "kontakt.titel": "Contact" });
  });

  test("fehlender Schlüssel, falscher Platzhalter, unbekannte Überschreibung, fremde Sprache → Startfehler mit allen Zeilen", async () => {
    await assert.rejects(ladeKernel({
      manifeste: [kontakt({ de: DE, en: { danke: "Thanks, {vorname}!" } })], log: () => {},
      tenant: { module: { kontakt: {} }, sprachen: ["de", "en", "it"], texte: { de: { "kontakt.titl": "x" }, fr: { "kontakt.titel": "x" }, it: { "kontakt.danke": "Grazie!" } } },
    }), (e: unknown) => {
      assert.ok(e instanceof KernelStartFehler);
      const z = e.fehler.join("\n");
      assert.match(z, /Modul 'kontakt' texte\.en\.danke: Platzhalter \{vorname\} statt \{name\}/);
      assert.match(z, /tenant\.json texte\.de\.kontakt\.titl: Schlüssel gibt es nicht/);
      assert.match(z, /tenant\.json texte\.fr: Sprache steht nicht in sprachen/);
      assert.match(z, /tenant\.json texte\.it\.kontakt\.danke: Platzhalter \{\} statt \{name\}/);
      assert.match(z, /Text 'kontakt\.titel' fehlt in Sprache 'en'/);
      assert.match(z, /Text 'kontakt\.titel' fehlt in Sprache 'it'/);
      return true;
    });
    await assert.rejects(ladeKernel({ manifeste: [kontakt({ DE: DE } as any)], tenant: { module: { kontakt: {} } }, log: () => {} }), /texte\.DE: Invalid key in record/);
  });

  test("GET /api/kernel/texte/:sprache mit ETag, unbekannte Sprache 404", async () => {
    const k = await ladeKernel({ manifeste: [kontakt({ de: DE })], tenant: { module: { kontakt: {} } }, log: () => {} });
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: (r) => k.authentifiziere(r) });
    const { port } = await host.starten(0);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/kernel/texte/de`);
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { "kontakt.danke": "Danke, {name}!", "kontakt.titel": "Kontakt" });
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/kernel/texte/de`, { headers: { "if-none-match": r.headers.get("etag")! } })).status, 304);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/kernel/texte/en`)).status, 404);
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });

  test("woerterbuch() typisiert, formatiere setzt mehrfach ein", () => {
    const t = woerterbuch(DE);
    assert.equal(t("danke", { name: "Max" }), "Danke, Max!");
    // @ts-expect-error unbekannter Schlüssel fällt beim Kompilieren auf
    assert.throws(() => t("gibtsnicht"));
    assert.equal(formatiere("{a}+{a}={b}", { a: 1, b: 2 }), "1+1=2");
  });
});
