import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { defineModul, ladeKernel } from "@mylib/kernel";
import moderation from "./index";
import { normalisieren, wortTreffer } from "./wortfilter";

describe("Wortfilter", () => {
  test("Normalisierung: Kleinschreibung, Akzente, Leetspeak", () => {
    assert.equal(normalisieren("Sch31ß3"), "scheisse");
    assert.equal(normalisieren("Ärger"), "arger");
    assert.equal(normalisieren("$p4m"), "spam");
  });
  test("Leetspeak, Großschreibung, Akzente und getrennte Buchstaben treffen; ganze Wörter, keine Teilstrings", () => {
    const liste = ["Spam", "Betrug"];
    assert.equal(wortTreffer("Das ist $p4m!", liste), true);
    assert.equal(wortTreffer("reiner BETRUG", liste), true);
    assert.equal(wortTreffer("bétrüg", liste), true);
    assert.equal(wortTreffer("s p a m", liste), true);
    assert.equal(wortTreffer("s.p.a.m", liste), true);
    assert.equal(wortTreffer("Spamfilter ist super", liste), false, "Teilstring");
    assert.equal(wortTreffer("Tolles Produkt, gerne wieder", liste), false);
  });
  test("ohne Liste (null oder leer) nie ein Treffer", () => {
    assert.equal(wortTreffer("spam", null), false);
    assert.equal(wortTreffer("spam", []), false);
  });
  test("Port text_pruefen: Standard null = kein Treffer, mit Liste Treffer, Zusatzfeld und zu langer Text werden abgelehnt", async () => {
    const nutzer = defineModul({ name: "pruefer", version: "0.1.0", zweck: "Test.", braucht: [], nutzt: ["moderation"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} });
    const lauf = async (cfg: object) => {
      const k = await ladeKernel({ manifeste: [moderation, nutzer], tenant: { module: { moderation: cfg, pruefer: {} } }, log: () => {} });
      try {
        const p = k.module.find((m) => m.manifest.name === "pruefer")!.kontext.ports.moderation!.text_pruefen!;
        const r = await p({ text: "so ein $p4m" });
        await assert.rejects(p({ text: "x", extra: 1 }));
        await assert.rejects(p({ text: "x".repeat(5001) }));
        return r;
      } finally { await k.stoppen(); }
    };
    assert.deepEqual(await lauf({}), { treffer: false });
    assert.deepEqual(await lauf({ wortliste: ["spam"] }), { treffer: true });
    await assert.rejects(ladeKernel({ manifeste: [moderation], tenant: { module: { moderation: { wortliste: ["a"] } } }, log: () => {} }));
  });
});
