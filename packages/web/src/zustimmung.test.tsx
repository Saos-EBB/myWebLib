import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import type { Api } from "./api.js";
import { ZustimmungsHinweis } from "./zustimmung.js";

const keinApi = (async () => { throw new Error("kein Aufruf beim Rendern erwartet"); }) as unknown as Api;

describe("Zustimmungs-Hinweis (k11)", () => {
  test("nichts offen → nichts", () => {
    assert.equal(renderToString(<ZustimmungsHinweis api={keinApi} start={[]} />), "");
  });
  test("offene AGB-Version mit Link zur Seite in der Sprache und Knopf", () => {
    const h = renderToString(<ZustimmungsHinweis api={keinApi} sprache="en" start={[{ art: "agb", version: "2.1" }]} />);
    assert.match(h, /<a href="\/dsgvo\/agb\?sprache=en" target="_blank" rel="noopener">Allgemeinen Geschäftsbedingungen<\/a> \(Version <!-- -->2.1<!-- -->\)/);
    assert.match(h, /Gelesen, ich stimme zu/);
    assert.match(h, /role="region" aria-labelledby="mylib-zustimmung-titel"/);
  });
});
