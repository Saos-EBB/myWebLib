#!/usr/bin/env node
// A1: prüft das license-Feld aller Pakete in <wurzel>/node_modules gegen die erlaubte Liste
// (AGENTS.md Regel 7) und <wurzel>/lizenzen-ausnahmen.json. Exit 1 bei Abweichung. Nur Node-Bordmittel.
// Aufruf: node bin/lizenzen.mjs [wurzel]   (Standard: Repo-Root)
//
// Ausnahmen: [{ "paket": "name" | "praefix-*", "lizenz": "...", "grund": "..." }]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ERLAUBT = new Set(["MIT", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "ISC", "PostgreSQL"]);
// Nicht freigegeben, aber kein Abbruch: wird nur gemeldet (Entscheidung Saos 2026-12-11, docs/plan/entscheidungen.md).
// Gilt nur, wenn der ganze Ausdruck genau diese Lizenz ist.
const NUR_MELDEN = new Set(["OFL-1.1"]);
const wurzel = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."));

// SPDX-Ausdruck: AND bindet stärker als OR, Klammern erlaubt. Unbekannte Bezeichner sind nicht erlaubt.
function ausdruckErlaubt(text) {
  const tok = text.replace(/\(/g, " ( ").replace(/\)/g, " ) ").split(/\s+/).filter(Boolean);
  let i = 0;
  const oder = () => { let ok = und(); while (tok[i] === "OR") { i++; const r = und(); ok = ok || r; } return ok; };
  const und = () => { let ok = atom(); while (tok[i] === "AND") { i++; const r = atom(); ok = ok && r; } return ok; };
  const atom = () => {
    if (tok[i] === "(") { i++; const r = oder(); if (tok[i] === ")") i++; return r; }
    let id = tok[i++] ?? "";
    while (tok[i] && !["AND", "OR", ")"].includes(tok[i])) id += " " + tok[i++];
    return ERLAUBT.has(id);
  };
  const r = oder();
  return r && i >= tok.length;
}

function lizenzText(pj) {
  if (typeof pj.license === "string") return pj.license;
  if (pj.license && typeof pj.license === "object" && typeof pj.license.type === "string") return pj.license.type;
  if (Array.isArray(pj.licenses)) {
    const t = pj.licenses.map((l) => (typeof l === "string" ? l : l?.type)).filter((x) => typeof x === "string");
    if (t.length) return t.join(" OR "); // alte Schreibweise: mehrere = Wahl
  }
  return null;
}

let ausnahmen = [];
const ausnahmeDatei = join(wurzel, "lizenzen-ausnahmen.json");
if (existsSync(ausnahmeDatei)) {
  ausnahmen = JSON.parse(readFileSync(ausnahmeDatei, "utf8"));
  if (!Array.isArray(ausnahmen) || ausnahmen.some((a) => typeof a?.paket !== "string" || typeof a?.lizenz !== "string" || typeof a?.grund !== "string")) {
    console.error("lizenzen-ausnahmen.json: erwartet [{ paket, lizenz, grund }]");
    process.exit(1);
  }
}
const ausgenommen = (name) => ausnahmen.some((a) => (a.paket.endsWith("*") ? name.startsWith(a.paket.slice(0, -1)) : name === a.paket));

const verstoesse = [];
const hinweise = [];
let anzahl = 0;

function pruefePaket(dir, fallbackName) {
  const datei = join(dir, "package.json");
  if (!existsSync(datei)) return;
  let pj;
  try { pj = JSON.parse(readFileSync(datei, "utf8")); } catch { verstoesse.push(`${fallbackName}: package.json nicht lesbar`); return; }
  const name = typeof pj.name === "string" ? pj.name : fallbackName;
  anzahl++;
  if (ausgenommen(name)) return;
  const l = lizenzText(pj);
  if (l === null) verstoesse.push(`${name}@${pj.version ?? "?"}: keine Lizenzangabe`);
  else if (NUR_MELDEN.has(l.trim())) hinweise.push(`${name}@${pj.version ?? "?"}: ${l}`);
  else if (!ausdruckErlaubt(l)) verstoesse.push(`${name}@${pj.version ?? "?"}: ${l}`);
}

function durchsuche(nm) {
  let eintraege;
  try { eintraege = readdirSync(nm, { withFileTypes: true }); } catch { return; }
  for (const e of eintraege) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue; // Symlinks = Workspaces
    const dir = join(nm, e.name);
    if (e.name.startsWith("@")) {
      for (const s of readdirSync(dir, { withFileTypes: true })) {
        if (s.isDirectory() && !s.isSymbolicLink()) paket(join(dir, s.name), `${e.name}/${s.name}`);
      }
    } else paket(dir, e.name);
  }
}
function paket(dir, name) {
  pruefePaket(dir, name);
  durchsuche(join(dir, "node_modules"));
}

durchsuche(join(wurzel, "node_modules"));

if (hinweise.length) {
  console.log(`Lizenzen: ${hinweise.length} nur gemeldet (nicht freigegeben, kein Abbruch)`);
  for (const h of hinweise.sort()) console.log(`  ${h}`);
}
if (verstoesse.length) {
  console.error(`Lizenzen: ${verstoesse.length} Abweichung(en) bei ${anzahl} Paketen`);
  for (const v of verstoesse.sort()) console.error(`  ${v}`);
  process.exit(1);
}
console.log(`Lizenzen: ${anzahl} Pakete, keine Abweichung`);
