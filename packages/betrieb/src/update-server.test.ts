import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antwort, hashKey, neuerKey, updateServer } from "./update-server";

const IMG = (c: string) => `reg.example.com/mylib@sha256:${c.repeat(64)}`;
function ordner(lizenzen: object, releases: object = { security: IMG("a"), voll: IMG("b") }) {
  const d = mkdtempSync(join(tmpdir(), "upd-"));
  writeFileSync(join(d, "lizenzen.json"), JSON.stringify(lizenzen));
  writeFileSync(join(d, "releases.json"), JSON.stringify(releases));
  return d;
}

test("neuerKey: Präfix, Länge, Hash passt", () => {
  const { key, hash } = neuerKey();
  assert.match(key, /^lz_[A-Za-z0-9_-]{32}$/);
  assert.equal(hash, hashKey(key));
  assert.notEqual(neuerKey().key, key);
});

test("antwort: Kanal, Ablauf, unbekannt, fehlend", () => {
  const d = ordner({
    [hashKey("lz_gratis-key")]: { kunde: "baeckerei", kanal: "security", bis: "2027-06-07" },
    [hashKey("lz_voll-key-1")]: { kunde: "tischler", kanal: "voll", bis: "2027-12-31" },
  });
  assert.deepEqual(antwort(d, "lz_gratis-key", "2026-12-07"), { status: 200, body: { kunde: "baeckerei", kanal: "security", image: IMG("a"), bis: "2027-06-07" } });
  assert.equal((antwort(d, "lz_voll-key-1", "2026-12-07").body as { image: string }).image, IMG("b"));
  assert.equal(antwort(d, "lz_gratis-key", "2027-06-07").status, 200); // letzter Tag gilt noch
  assert.equal(antwort(d, "lz_gratis-key", "2027-06-08").status, 403);
  assert.equal(antwort(d, "lz_falsch-key", "2026-12-07").status, 401);
  assert.equal(antwort(d, undefined, "2026-12-07").status, 401);
  assert.equal(antwort(d, "__proto__", "2026-12-07").status, 401);
});

test("antwort: Release ohne Digest oder kaputte Lizenz wirft", () => {
  const k = { [hashKey("lz_x-key-123")]: { kunde: "x", kanal: "voll", bis: "2099-01-01" } };
  assert.throws(() => antwort(ordner(k, { voll: "reg.example.com/mylib:latest" }), "lz_x-key-123", "2026-12-07"), /ohne Digest/);
  const kaputt = { [hashKey("lz_x-key-123")]: { kunde: "x", kanal: "alles", bis: "2099-01-01" } };
  assert.throws(() => antwort(ordner(kaputt), "lz_x-key-123", "2026-12-07"), /kaputt/);
});

test("HTTP: 200 mit Key, 401 ohne, 404 andere Pfade, 500 bei kaputter Datei, Dateien werden neu gelesen", async () => {
  const d = ordner({ [hashKey("lz_http-key-1")]: { kunde: "tischler", kanal: "voll", bis: "2099-01-01" } });
  const s = updateServer(d);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  const hol = (pfad: string, key?: string) => fetch(url + pfad, { headers: key ? { authorization: `Bearer ${key}` } : {} });
  try {
    const r = await hol("/v1/update", "lz_http-key-1");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(((await r.json()) as { image: string }).image, IMG("b"));
    assert.equal((await hol("/v1/update")).status, 401);
    assert.equal((await hol("/v1/anders", "lz_http-key-1")).status, 404);
    writeFileSync(join(d, "releases.json"), JSON.stringify({ voll: IMG("c") }));
    assert.equal(((await (await hol("/v1/update", "lz_http-key-1")).json()) as { image: string }).image, IMG("c"));
    writeFileSync(join(d, "lizenzen.json"), "{kaputt");
    assert.equal((await hol("/v1/update", "lz_http-key-1")).status, 500);
  } finally {
    s.close();
  }
});
