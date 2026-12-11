#!/usr/bin/env node
// A7: misst Ollama-Modelle (RAM-Spitze, VRAM) und trägt sie in bedarf.modelle der Manifeste ein.
// Für Saos' Rechner mit Ollama: npm run messen:modelle (OLLAMA_URL optional).
// Eigener Code. Umgebung: OLLAMA_URL, MESSEN_WURZEL (Repo-Wurzel), MESSEN_OHNE_KATALOG=1 (kein `npm run katalog`).
import { readdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ersetzeModellWerte, maschinenName } from "./messen-lib.mjs";

const wurzel = process.env.MESSEN_WURZEL ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const url = (process.env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
const MB = 1048576;
const heute = new Date().toISOString().slice(0, 10);
const schlaf = (ms) => new Promise((r) => setTimeout(r, ms));
const FRIST_MS = 600_000;

async function post(pfad, body) {
  const r = await fetch(url + pfad, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(FRIST_MS) });
  if (!r.ok) throw new Error(`${pfad}: HTTP ${r.status}`);
  return r.json();
}

/** Summe RSS (MB) aller Prozesse, deren Name mit "ollama" beginnt (Linux /proc). null, wenn keiner (z. B. Ollama auf anderem Rechner). */
function ollamaRssMb() {
  let sum = 0, n = 0;
  try {
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const s = readFileSync(`/proc/${d}/status`, "utf8");
        if (!/^Name:\s*ollama/m.test(s)) continue;
        const kb = /^VmRSS:\s*(\d+)\s*kB/m.exec(s);
        if (kb) { sum += Number(kb[1]) / 1024; n++; }
      } catch { /* Prozess weg */ }
    }
  } catch { return null; }
  return n ? sum : null;
}

async function bildBase64() {
  try {
    const sharp = createRequire(import.meta.url)("sharp");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="white"/><g font-family="sans-serif" font-size="24" fill="black"><text x="20" y="40">Rechnung Nr. SM-2025-1</text><text x="20" y="80">Muster Lieferant GmbH, UID ATU12345678</text><text x="20" y="120">Datum: 2025-03-15</text><text x="20" y="180">Netto 100,00 EUR</text><text x="20" y="210">USt 20% 20,00 EUR</text><text x="20" y="240">Brutto 120,00 EUR</text></g></svg>`;
    return (await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64");
  } catch {
    return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // 1x1, nur Notbehelf
  }
}

const istEmbedding = (m) => /embed|bge|minilm|nomic/i.test(m);

async function messe(modell, bild) {
  await post("/api/generate", { model: modell, keep_alive: 0 }).catch(() => {}); // vorher entladen
  await schlaf(500);
  let spitze = ollamaRssMb(), laeuft = true;
  const abtast = (async () => { while (laeuft) { const v = ollamaRssMb(); if (v !== null && (spitze === null || v > spitze)) spitze = v; await schlaf(200); } })();
  const t0 = Date.now();
  try {
    if (istEmbedding(modell)) await post("/api/embed", { model: modell, input: ["Rechnung Nr. SM-2025-1 über 120,00 EUR brutto."] });
    else await post("/api/chat", { model: modell, stream: false, options: { temperature: 0 }, messages: [{ role: "user", content: "Lies die Rechnung: rechnungsnummer und brutto_cent.", images: [bild] }] });
  } finally { laeuft = false; await abtast; }
  const dauerMs = Date.now() - t0;
  const ps = await (await fetch(url + "/api/ps", { signal: AbortSignal.timeout(30_000) })).json();
  const e = (ps.models ?? []).find((x) => x.name === modell || x.name.startsWith(modell + ":"));
  const vramMb = e?.size_vram != null ? Math.ceil(e.size_vram / MB) : null;
  return { ramMb: spitze === null ? null : Math.ceil(spitze), vramMb, dauerMs };
}

// 1. Ollama erreichbar?
try {
  const r = await fetch(url + "/api/tags", { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
} catch (e) {
  console.error(`Ollama nicht erreichbar unter ${url} (${e.message}). Ollama starten oder OLLAMA_URL setzen. Nichts geschrieben.`);
  process.exit(1);
}

// 2. Modelle aus den Manifesten
const dateien = readdirSync(join(wurzel, "module"), { withFileTypes: true }).filter((d) => d.isDirectory())
  .map((d) => join(wurzel, "module", d.name, "src", "index.ts")).filter((p) => existsSync(p));
const quellen = new Map(dateien.map((p) => [p, readFileSync(p, "utf8")]));
const modelle = [...new Set([...quellen.values()].flatMap((q) => [...q.matchAll(/\{\s*modell:\s*"([^"]+)"/g)].map((m) => m[1])))].sort();
if (!modelle.length) { console.error("Keine Modelle in bedarf.modelle gefunden. Nichts geschrieben."); process.exit(1); }

// 3. Messen
const maschine = maschinenName();
const bild = await bildBase64();
const ergebnisse = [];
for (const m of modelle) {
  try {
    const r = await messe(m, bild);
    console.log(`${m}: RAM ${r.ramMb ?? "nicht messbar"} MB, VRAM ${r.vramMb ?? "unbekannt"} MB (${r.dauerMs} ms)`);
    ergebnisse.push({ modell: m, ...r });
  } catch (e) {
    console.error(`${m}: Messung fehlgeschlagen (${e.message}), Wert bleibt null`);
    ergebnisse.push({ modell: m, fehler: e.message });
  }
}

// 4. Schreiben
for (const [p, q] of quellen) {
  let neu = q;
  for (const r of ergebnisse) {
    if (r.fehler || !new RegExp(`modell:\\s*"${r.modell.replace(/[.:]/g, "\\$&")}"`).test(neu)) continue;
    neu = ersetzeModellWerte(neu, r.modell, { ramMb: r.ramMb, vramMb: r.vramMb, gemessenAm: heute, messMaschine: maschine });
  }
  if (neu !== q) writeFileSync(p, neu);
}
const md = join(wurzel, "docs", "plan", "messung.md");
const zeilen = ergebnisse.map((r) => r.fehler
  ? `| \`${r.modell}\` | Fehler: ${r.fehler} | | |`
  : `| \`${r.modell}\` | ${r.ramMb ?? "nicht messbar (kein lokaler Ollama-Prozess)"} | ${r.vramMb ?? "unbekannt"} | ${r.dauerMs} |`);
appendFileSync(md, `\n## Modelle ${heute}\n\nMaschine: ${maschine}. Ollama: ${url}. Je Modell zuerst entladen, dann ein Beispielaufruf (Bild-Beleg als PNG für Bildmodelle, ein Satz für Embedding-Modelle). RAM = Spitze der Summe RSS aller Prozesse mit Namen \`ollama*\`, abgetastet alle 200 ms (inklusive Ollama-Server). VRAM = \`size_vram\` aus \`/api/ps\` nach dem Aufruf.\n\n| Modell | RAM-Spitze MB | VRAM MB | Dauer ms |\n|---|---|---|---|\n${zeilen.join("\n")}\n`);

if (!process.env.MESSEN_OHNE_KATALOG) {
  const k = spawnSync("npm", ["run", "katalog"], { cwd: wurzel, stdio: "inherit" });
  if (k.status !== 0) process.exit(k.status ?? 1);
}
