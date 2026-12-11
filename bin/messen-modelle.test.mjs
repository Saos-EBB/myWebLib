// A7: bin/messen-modelle.mjs gegen gemocktes Ollama (lokaler HTTP-Server). Kein echtes Ollama.
// Vertrag des Skripts für die Tests:
//   MESSEN_WURZEL      Repo-Wurzel (Standard: Elternordner von bin/); gelesen/geschrieben werden
//                      <wurzel>/module/*/src/index.ts und <wurzel>/docs/plan/messung.md
//   MESSEN_OHNE_KATALOG=1  überspringt den abschließenden `npm run katalog`
//   OLLAMA_URL         Basis-URL (Standard http://127.0.0.1:11434)
//   Modelle = alle `modell: "<name>"`-Einträge in bedarf.modelle der index.ts-Quellen.
//   /api/ps liefert { models: [{ name, size_vram }] }, vramMb = ceil(size_vram / 1048576).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const skript = join(dirname(fileURLToPath(import.meta.url)), "messen-modelle.mjs");
const eintrag = (m) => `{ modell: "${m}", ramMb: null, vramMb: null, gemessenAm: null, messMaschine: null }`;
const quelle = (modelle) => `export default {
  name: "x",
  bedarf: { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null${
    modelle.length ? `, modelle: [${modelle.map(eintrag).join(", ")}]` : ""} },
};
`;
const MB = 1048576;

function baueWurzel() {
  const w = mkdtempSync(join(tmpdir(), "a7-"));
  const mod = { belege: ["qwen2.5vl:7b"], wissen: ["bge-m3", "qwen2.5vl:7b"], kontakt: [] };
  for (const [n, m] of Object.entries(mod)) {
    mkdirSync(join(w, "module", n, "src"), { recursive: true });
    writeFileSync(join(w, "module", n, "src", "index.ts"), quelle(m));
  }
  mkdirSync(join(w, "docs", "plan"), { recursive: true });
  writeFileSync(join(w, "docs", "plan", "messung.md"), "# Messung\n");
  return w;
}
const lies = (w) => Object.fromEntries(["belege", "wissen", "kontakt"].map((n) => [n, readFileSync(join(w, "module", n, "src", "index.ts"), "utf8")]));

function lauf(url, wurzel) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [skript], { env: { ...process.env, OLLAMA_URL: url, MESSEN_WURZEL: wurzel, MESSEN_OHNE_KATALOG: "1" } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => p.kill(), 60000);
    p.on("close", (code) => { clearTimeout(t); res({ code, out, err }); });
  });
}

describe("A7 messen-modelle ohne Ollama", () => {
  test("nicht erreichbar: Exit != 0, klare Meldung, nichts geändert", async () => {
    const w = baueWurzel();
    const vorher = lies(w);
    const messung = readFileSync(join(w, "docs", "plan", "messung.md"), "utf8");
    const r = await lauf("http://127.0.0.1:1", w);
    assert.notEqual(r.code, 0);
    assert.match(r.err + r.out, /Ollama/i);
    assert.deepEqual(lies(w), vorher);
    assert.equal(readFileSync(join(w, "docs", "plan", "messung.md"), "utf8"), messung);
    rmSync(w, { recursive: true, force: true });
  });
});

describe("A7 messen-modelle mit gemocktem Ollama", () => {
  let server, url; const aufrufe = [];
  before(async () => {
    server = http.createServer((req, res) => {
      let body = ""; req.on("data", (d) => (body += d));
      req.on("end", () => {
        aufrufe.push(`${req.method} ${req.url}`);
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/ps") return res.end(JSON.stringify({ models: [
          { name: "qwen2.5vl:7b", size: 7000 * MB, size_vram: 5723 * MB - 100 },
          { name: "bge-m3:latest", size: 1200 * MB, size_vram: 1100 * MB - 100 },
        ] }));
        if (req.url === "/api/embed" || req.url === "/api/embeddings") return res.end(JSON.stringify({ embeddings: [[0.1, 0.2]], embedding: [0.1, 0.2] }));
        if (req.url === "/api/chat") return res.end(JSON.stringify({ message: { role: "assistant", content: "{}" }, done: true }));
        if (req.url === "/api/generate") return res.end(JSON.stringify({ response: "{}", done: true }));
        if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [] }));
        res.statusCode = 404; res.end("{}");
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  test("Werte landen in allen Manifesten, die das Modell nennen; andere bleiben unberührt", async () => {
    const w = baueWurzel();
    const vorher = lies(w);
    const r = await lauf(url, w);
    assert.equal(r.code, 0, r.err + r.out);
    const nachher = lies(w);
    const modellZeile = (q, m) => q.split("\n").join(" ").match(new RegExp(`\\{ modell: "${m.replace(/[.:]/g, "\\$&")}"[^}]*\\}`))?.[0];
    for (const [n, m, vram] of [["belege", "qwen2.5vl:7b", 5723], ["wissen", "qwen2.5vl:7b", 5723], ["wissen", "bge-m3", 1100]]) {
      const z = modellZeile(nachher[n], m);
      assert.ok(z, `${n}/${m} fehlt`);
      assert.match(z, new RegExp(`vramMb:\\s*${vram}\\b`));
      assert.match(z, /gemessenAm:\s*"\d{4}-\d{2}-\d{2}"/);
      assert.match(z, /messMaschine:\s*"[^"]+"/);
      assert.doesNotMatch(z, /ramMb:\s*-/);
    }
    assert.equal(nachher.kontakt, vorher.kontakt);
    // modul-eigenes bedarf (ohne modelle) bleibt null
    assert.match(nachher.belege, /bedarf:\s*\{\s*ramMb:\s*null,\s*cpuKerne:\s*null,\s*diskMb:\s*null/);
    assert.ok(aufrufe.includes("POST /api/embed") || aufrufe.includes("POST /api/embeddings"), "Embedding-Aufruf fehlt");
    assert.ok(aufrufe.some((a) => a === "POST /api/chat" || a === "POST /api/generate"), "Chat-Aufruf fehlt");
    assert.ok(aufrufe.includes("GET /api/ps"), "/api/ps nicht abgefragt");
    rmSync(w, { recursive: true, force: true });
  });

  test("Rohdaten werden an messung.md angehängt, Bestehendes bleibt", async () => {
    const w = baueWurzel();
    const r = await lauf(url, w);
    assert.equal(r.code, 0, r.err + r.out);
    const md = readFileSync(join(w, "docs", "plan", "messung.md"), "utf8");
    assert.ok(md.startsWith("# Messung\n"));
    assert.match(md, /qwen2\.5vl:7b/);
    assert.match(md, /bge-m3/);
    rmSync(w, { recursive: true, force: true });
  });

  test("zweiter Lauf ändert die Manifest-Struktur nicht (nur Werte)", async () => {
    const w = baueWurzel();
    await lauf(url, w);
    const eins = lies(w);
    const r = await lauf(url, w);
    assert.equal(r.code, 0, r.err + r.out);
    const norm = (s) => s.replace(/gemessenAm:\s*"[^"]*"/g, "D").replace(/ramMb:\s*[\d.]+/g, "R");
    assert.equal(norm(lies(w).wissen), norm(eins.wissen));
    rmSync(w, { recursive: true, force: true });
  });
});
