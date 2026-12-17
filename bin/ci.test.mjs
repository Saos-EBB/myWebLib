// U-app: die CI baut nur noch über den Kernel (kein Job auf skeletons/), die Test-DB kommt aus demselben Containerfile wie der Stack.
// Prüft die Dateien als Text (kein YAML-Parser im Repo); die Syntax prüft GitHub beim Lauf.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const lies = (...p) => readFileSync(join(wurzel, ...p), "utf8");
const ci = lies(".github", "workflows", "ci.yml");
const jobs = [...ci.matchAll(/^  ([a-z0-9-]+):\s*$/gm)].map((m) => m[1]).filter((j) => !["push", "pull_request"].includes(j));

describe("CI (U-app)", () => {
  test("Jobs: lib und audit; keine Jobs der Skelette (s2-smoke, s3, s4, kernel, kernel-orte)", () => {
    assert.deepEqual(jobs.filter((j) => ["lib", "audit", "kernel", "kernel-orte", "s2-smoke", "s3", "s4"].includes(j)), ["lib", "audit"]);
  });
  test("kein Schritt baut, testet oder startet etwas aus den alten Skeletten (nur Kommentare dürfen sie nennen)", () => {
    const ohneKommentare = ci.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    assert.doesNotMatch(ohneKommentare, /skeletons\//);
    assert.doesNotMatch(ohneKommentare, /client\.json/);
  });
  test("lib: Test-DB aus postgres.Containerfile (Ziel postgis), KERNEL_TEST_PG, alle Tests, Lizenzen, Kunden-Exporte, Smoke-Matrix mit und ohne DB", () => {
    for (const teil of ["postgres.Containerfile", "--target postgis", "KERNEL_TEST_PG:", "npm run typecheck", "npm test", "npm run lizenzen", "bin/ci-kunden.sh", "SMOKE_OHNE_DB=1 bin/smoke-matrix.sh", "      - name: Smoke-Matrix mit DB"]) {
      assert.ok(ci.includes(teil), teil);
    }
  });
  test("Containerfile: Ziele basis und postgis, Basis-Image mit Digest gepinnt, PostGIS-Paket mit Version", () => {
    const c = lies("packages", "betrieb", "kernel", "postgres.Containerfile");
    assert.match(c, /^FROM docker\.io\/pgvector\/pgvector:[0-9.]+-pg16-trixie@sha256:[0-9a-f]{64} AS basis$/m);
    assert.match(c, /^FROM basis AS postgis$/m);
    assert.match(c, /postgresql-16-postgis-3=\S+/);
  });
  test("der Stack nutzt dasselbe Containerfile mit Ziel basis oder postgis (compose.yml)", () => {
    const y = lies("packages", "betrieb", "kernel", "compose.yml");
    assert.match(y, /dockerfile: postgres\.Containerfile/);
    assert.match(y, /target: \$\{DB_ZIEL:-basis\}/);
    assert.match(y, /db-erweiterungen:/);
    assert.match(y, /db-erweiterungen: \{ condition: service_healthy \}/);
  });
  test("bin/ci-kunden.sh und bin/smoke-matrix.sh sind ausführbar; ci-kunden bricht bei keinem Kunden ab, ohne ihn zu nennen", () => {
    for (const f of ["ci-kunden.sh", "smoke-matrix.sh"]) assert.ok(statSync(join(wurzel, "bin", f)).mode & 0o100, f);
    const sh = lies("bin", "ci-kunden.sh");
    assert.match(sh, /--caddy/);
    assert.match(sh, /Kunden-Exporte: /);
    assert.equal(spawnSync("bash", ["-n", join(wurzel, "bin", "ci-kunden.sh")]).status, 0);
    assert.equal(spawnSync("bash", ["-n", join(wurzel, "bin", "smoke-matrix.sh")]).status, 0);
  });
});
