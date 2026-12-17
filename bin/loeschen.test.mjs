// U-loeschen: Struktur nach dem Löschen der Skelette, der client.json der Kunden und der Alt-Dateien von maschenwerk (u04).
// Prüft, was im Git steht (git ls-files), nicht den Arbeitsordner: nicht eingecheckte Reste (.ua/, node_modules) zählen nicht.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const tracked = (...pfade) => execFileSync("git", ["ls-files", "-z", "--", ...pfade], { cwd: wurzel, encoding: "utf8" }).split("\0").filter(Boolean);
const lies = (f) => readFileSync(join(wurzel, f), "utf8");
const KUNDEN = ["werkraum", "pizzeria", "verdealbero", "halde", "kern", "zirbn", "maschenwerk", "kiez", "campus-match"];

describe("gelöscht (Kriterien 1 und 2)", () => {
  test("skeletons/ ist nicht im Git", () => assert.deepEqual(tracked("skeletons"), []));
  test("keine client.json, keine Alt-Dateien von maschenwerk", () => {
    assert.deepEqual(tracked("clients/*/client.json"), []);
    for (const f of ["site.json", "about.json", "design.md", "public/mondnacht.css", "public/bogen.webp", "public/bogen-maske.png"]) assert.deepEqual(tracked(`clients/maschenwerk/${f}`), [], f);
  });
  test("alle 9 Kunden haben weiter ihre Kernel-Dateien (tenant.json, Rechtstexte)", () => {
    for (const k of KUNDEN) {
      assert.equal(typeof JSON.parse(lies(`clients/${k}/tenant.json`)).module, "object", `${k}/tenant.json`);
      assert.ok(tracked(`clients/${k}/rechtstexte`).length >= 2, `${k}: Rechtstexte`);
    }
  });
  test("maschenwerk behält Texte, Bilder und Nachweise, die nicht freigegeben waren zu löschen", () => {
    for (const f of ["tenant.json", "bildnachweise.md", "logo.svg", "favicon.png", "inhalte/start.json", "public/ruinenkapelle-1280.webp", "public/rahmen-1-storm.webp"]) assert.equal(tracked(`clients/maschenwerk/${f}`).length, 1, f);
  });
});

describe("Kunden (Kriterium 3)", () => {
  test("jeder Ordner unter clients/ mit getrackten Dateien hat eine tenant.json mit module", () => {
    const ordner = new Set(tracked("clients").map((f) => f.split("/")[1]));
    assert.ok(ordner.size >= 9);
    for (const o of ordner) assert.equal(typeof JSON.parse(lies(`clients/${o}/tenant.json`)).module, "object", o);
  });
});

describe("kein Code liest die alten Dateien (Kriterium 4)", () => {
  // Kommentarzeilen (// * /* #) zählen nicht: Herkunftsangaben (Regel 6) bleiben
  const ohneKommentare = (text) => text.split("\n").filter((z) => !/^\s*(\/\/|\*|\/\*|#)/.test(z)).join("\n");
  // Ausnahmen mit Grund (Kandidatenliste in docs/plan/status/U-loeschen.md): Umzugs-Werkzeuge lesen nur relativ zu --quelle/Fixture
  const AUSNAHMEN = new Set([
    "bin/mylib-kernel.mjs", // `skip` für client.json in `new --from` (fängt fremde Altordner ab)
    "bin/mylib-kernel.test.mjs", // legt eigene client.json im Temp-Ordner an
    "packages/betrieb/src/gatus.test.ts", // prüft, dass ein alter client.json-Ordner kein Mandant ist
    "bin/s1-migrieren.mjs", "bin/s2-umstellen.mjs", "bin/s2-umstellen-lib.mjs", "bin/s3-umstellen.mjs", "bin/s3-umstellen-lib.mjs",
    "bin/umstellung-s2.test.mjs", "bin/umstellung-s3.test.mjs", "bin/loeschen.test.mjs",
  ]);
  const dateien = () => [
    ...readdirSync(join(wurzel, "bin")).filter((f) => /\.(mjs|sh)$/.test(f)).map((f) => `bin/${f}`),
    ...tracked("packages/*/src/*", "module/*/src/*", "module/*/ui/*", ".github/workflows/*").filter((f) => /\.(ts|tsx|mjs|yml)$/.test(f)),
    "package.json",
  ].filter((f) => !AUSNAHMEN.has(f) && !f.startsWith("packages/core/") && !f.startsWith("module/inhalte/src/aus-client") && existsSync(join(wurzel, f)));
  test("weder skeletons/ noch client.json, site.json, about.json in Code (ohne Kommentare)", () => {
    const fund = [];
    for (const f of dateien()) {
      const code = ohneKommentare(lies(f));
      if (/skeletons\//.test(code)) fund.push(`${f}: skeletons/`);
      if (/\b(client|site|about)\.json\b/.test(code)) fund.push(`${f}: client/site/about.json`);
    }
    assert.deepEqual(fund, []);
  });
  test("Umzugs-Werkzeuge: ohne --quelle Exit 2 (s1, s2, s3), nichts geschrieben", () => {
    const lauf = (skript, args) => {
      try {
        execFileSync("node", [join(wurzel, "bin", `${skript}.mjs`), ...args], { cwd: wurzel, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return { status: 0, stderr: "" };
      } catch (e) { return { status: e.status, stderr: String(e.stderr) }; }
    };
    for (const [skript, args] of [["s1-migrieren", ["halde"]], ["s2-umstellen", ["dateien", "halde"]], ["s3-umstellen", ["dateien", "maschenwerk"]]]) {
      const r = lauf(skript, args);
      assert.equal(r.status, 2, skript);
      assert.match(r.stderr, /Quelle gelöscht \(U-loeschen\); --quelle <ordner>/, skript);
    }
    assert.deepEqual(execFileSync("git", ["status", "--porcelain", "--", "clients"], { cwd: wurzel, encoding: "utf8" }).split("\n").filter((z) => /tenant\.json/.test(z)), [], "tenant.json unverändert");
  });
});

describe("Workspaces und Lockfile (Kriterium 5)", () => {
  test("Root-package.json: workspaces ohne skeletons und seed", () => {
    const ws = JSON.parse(lies("package.json")).workspaces;
    assert.ok(Array.isArray(ws) && ws.length > 0);
    assert.deepEqual(ws.filter((w) => w.includes("skeletons") || w.includes("seed")), []);
  });
  test("package-lock.json ohne Schlüssel skeletons/… und seed…", () => {
    const keys = Object.keys(JSON.parse(lies("package-lock.json")).packages);
    assert.deepEqual(keys.filter((k) => k.startsWith("skeletons/") || k.startsWith("seed")), []);
  });
});

describe("YourBrand-Demo unverändert in seed/quellen/yourbrand (Kriterium 6)", () => {
  // Blob-Hashes der Dateien im myLib-Commit cda32f9 (git rev-parse cda32f9:<alter Pfad>), fest eingetragen, damit der Test im flachen CI-Klon läuft
  const BLOBS = {
    "demo-users.yaml": "b5ab794086f7b4e418c0af49daa649fcbf9b778f",
    "demo-relations.yaml": "1a25f5aeeb41be6bcb3ec9b58e11044217e1da48",
    "demo-seed.ts": "a2b761fc5c386ca0d7d523e97da466d4d2e87a3a",
    "demo-relations-seed.ts": "228014764cd9581723db923336fb3b0bba0ae485",
    "demo-full-reset.ts": "03034f0e68de28db7a4698e5611af6bd95a665d2",
    "demo-seed-path.ts": "ce5c96de5b3b160e8d467bc24247c55b1c6e387b",
    "demo-seed-path.spec.ts": "1fb1f30e38e51c29e1646bcb70a68b51415b3ead",
    "seed-shared.ts": "92e148b75dbabef0aaead6146a44bcdadf7b403a",
    "seed-backdate.ts": "617d84a274604d8df629438c9451c4c4dcb3a728",
    "seed-board-care.ts": "91f6d74cbe41aa1c7006925de2e0e47adbe27419",
    "seed-cities.ts": "cea82d74ec535524d71b69fcf41248561a25df5f",
    "seed-coin-transactions.ts": "1d6225b4025a40d10e43d5f6efe327e46b9e0cd2",
    "seed-extra-users.ts": "191bd2d503cfab6c64c07326fb09434a0170dff7",
    "seed-media.ts": "b2b99b5aa944c5a36ab52dd44cdd22b38a4e4a2f",
    "seed-shop.ts": "cd1b04cb2fcf7665cfe851c80932b3f425107177",
    "seed-subscriptions-payments.ts": "a89a7f39ecdaa9100cbe73b32fddcd332dd4ef10",
    "LICENSE": "a90bf63523d2cc847001ebec4e4c3bca0c304734",
    "ASSETS.md": "ee65468e5e68ec7306c868d2c0decd4ab29313b6",
  };
  const dir = "seed/quellen/yourbrand";
  const blob = (f) => { const b = readFileSync(join(wurzel, f)); return createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex"); };
  test("genau die 16 Seed-Dateien, LICENSE, ASSETS.md und README.md; keine cities.csv", () => {
    assert.deepEqual(readdirSync(join(wurzel, dir)).sort(), [...Object.keys(BLOBS), "README.md"].sort());
    assert.equal(Object.keys(BLOBS).length, 18);
    assert.equal(existsSync(join(wurzel, dir, "cities.csv")), false);
    assert.equal(tracked(dir).length, 19);
  });
  test("Inhalt jeder der 18 Dateien = Blob im alten Pfad (cda32f9), unverändert", () => {
    for (const [f, hash] of Object.entries(BLOBS)) assert.equal(blob(`${dir}/${f}`), hash, f);
  });
  test("README nennt Herkunftspfad, cda32f9, „All rights reserved“ und ASSETS.md", () => {
    const r = lies(`${dir}/README.md`);
    for (const x of ["skeletons/s4-community/backend/src/database/seeds/", "cda32f9", "All rights reserved", "ASSETS.md", "Seed-Konzept"]) assert.ok(r.includes(x), x);
    assert.match(lies(`${dir}/LICENSE`), /All rights reserved/);
  });
  test("seed ist kein Workspace, hat kein package.json/tsconfig.json, steht in .dockerignore", () => {
    assert.deepEqual(tracked("seed").filter((f) => /(^|\/)(package|tsconfig[^/]*)\.json$/.test(f)), []);
    assert.ok(lies(".dockerignore").split("\n").includes("seed"));
  });
});

describe("CI", () => {
  test("ci.yml: kein Schritt aus skeletons/ (Code ohne Kommentare)", () => {
    const code = lies(".github/workflows/ci.yml").split("\n").filter((z) => !/^\s*#/.test(z)).join("\n");
    assert.doesNotMatch(code, /skeletons/);
  });
});
