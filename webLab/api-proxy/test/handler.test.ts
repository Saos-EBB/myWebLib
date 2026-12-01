import assert from "node:assert/strict";
import { test } from "node:test";
import { respond, CACHE_CONTROL } from "../handler.ts";
import { parseHours } from "../github-contributions.ts";

test("Fehler im Abruf: 502 und JSON null", async () => {
  const r = await respond(async () => { throw new Error("netz"); });
  assert.equal(r.status, 502);
  assert.equal(await r.json(), null);
});

test("kein Ergebnis: 502, Ergebnis: 200 mit Cache-Header", async () => {
  assert.equal((await respond(async () => null)).status, 502);
  const r = await respond(async () => ({ a: 1 }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), CACHE_CONTROL);
});

test("parseHours: zu wenige Balken ergeben null", () => {
  assert.equal(parseHours("<svg></svg>"), null);
});
