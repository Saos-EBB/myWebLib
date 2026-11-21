import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { loadClient, validateClient, variants, formatPrice, themeCss, MODULES } from "./index";

const halde = () => loadClient(join(__dirname, "..", "..", "..", "clients", "halde"));

test("halde client.json ist gültig", () => { assert.equal(halde().slug, "halde"); });

test("Varianten: eine pro Glasur, Preis aus Produkt", () => {
  const v = variants(halde().products[0]);
  assert.equal(v.length, 4);
  assert.equal(v[0].sku, "halde-fjord");
  assert.deepEqual(v[0].attributes, { glaze: "fjord" });
  assert.equal(v[0].priceCents, 4900);
  assert.equal(v[0].color, "#2f5d62");
});

test("Varianten: Kreuzprodukt und Aufpreis", () => {
  const v = variants({ slug: "k", name: "K", priceCents: 1000, options: [
    { key: "a", label: "A", values: [{ value: "x", label: "X" }, { value: "y", label: "Y", priceDeltaCents: 500 }] },
    { key: "b", label: "B", values: [{ value: "1", label: "1" }, { value: "2", label: "2" }] },
  ] });
  assert.deepEqual(v.map((x) => [x.sku, x.priceCents]), [["k-x-1", 1000], ["k-x-2", 1000], ["k-y-1", 1500], ["k-y-2", 1500]]);
});

test("falsche Querverweise werden gemeldet", () => {
  const c = structuredClone(halde()) as any;
  c.page.product = "gibtsnicht";
  assert.throws(() => validateClient(c), /page.product/);
});

test("Schema greift (CSS-Injection im Token)", () => {
  const c = structuredClone(halde()) as any;
  c.theme.tokens.bg = "red;}body{display:none";
  assert.throws(() => validateClient(c), /tokens/);
});

test("Mail-Tokens müssen Hex sein", () => {
  const c = structuredClone(halde()) as any;
  c.theme.tokens.accent = "color-mix(in srgb, red 50%, blue)";
  assert.throws(() => validateClient(c), /tokens.accent muss eine Hex-Farbe/);
});

test("owner ist Pflicht", () => {
  const c = structuredClone(halde()) as any;
  delete c.owner;
  assert.throws(() => validateClient(c), /owner/);
});

test("Modulliste passt zum Schema", () => {
  const schema = JSON.parse(readFileSync(join(__dirname, "..", "client.schema.json"), "utf8"));
  assert.deepEqual(schema.properties.modules.items.enum, [...MODULES]);
});

test("Preis und Tokens", () => {
  assert.equal(formatPrice(4900).replace(/\s/g, " "), "49 €");
  assert.equal(formatPrice(490).replace(/\s/g, " "), "4,90 €");
  assert.match(themeCss(halde()), /^:root\{--bg:#efede8;/);
});
