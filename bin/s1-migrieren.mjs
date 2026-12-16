#!/usr/bin/env node
// Einmalige Umstellung (U-s1): S1-Steckbrief clients/<slug>/client.json → Kernel-Dateien im selben Ordner:
//   tenant.json, inhalte/start.json, rechtstexte/impressum.json, rechtstexte/datenschutz.json
// Aufruf: node bin/s1-migrieren.mjs <slug> [--ueberschreiben]
// Die Umwandlung steckt in module/inhalte/src/aus-client.ts (`ausClient`, getestet). Nicht abbildbare Teile
// (Tokens ohne Kernel-Entsprechung, Tönung) werden ausgegeben. client.json bleibt unverändert liegen.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import inhalte from "../module/inhalte/dist/index.js";

const { ausClient } = inhalte;
const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { ueberschreiben: { type: "boolean" } } });
const slug = positionals[0];
if (!slug || !/^[a-z][a-z0-9-]{1,40}$/.test(slug)) { console.error("Aufruf: node bin/s1-migrieren.mjs <slug> [--ueberschreiben]"); process.exit(2); }
const ordner = join(process.env.MYLIB_CLIENTS ?? join(wurzel, "clients"), slug);
const client = JSON.parse(readFileSync(join(ordner, "client.json"), "utf8"));
if (client.tier !== "s1") { console.error(`${slug}: tier '${client.tier}', nur s1 wird umgestellt`); process.exit(2); }

// Fontsource-Pakete (alle OFL-1.1, nur gemeldet): Schriftfamilie, Datei im Paket und Gewichtsbereich.
const SCHRIFTEN = {
  "@fontsource-variable/fraunces": { familie: "Fraunces Variable", datei: "fraunces-latin-wght-normal.woff2", gewicht: "100 900" },
  "@fontsource-variable/manrope": { familie: "Manrope Variable", datei: "manrope-latin-wght-normal.woff2", gewicht: "200 800" },
  "@fontsource-variable/hanken-grotesk": { familie: "Hanken Grotesk Variable", datei: "hanken-grotesk-latin-wght-normal.woff2", gewicht: "100 900" },
  "@fontsource/gloock": { familie: "Gloock", datei: "gloock-latin-400-normal.woff2", gewicht: "400" },
};
const schriften = (client.theme.fonts ?? []).map((f) => {
  const paket = f.replace(/\/[a-z0-9-]+\.css$/, "");
  const s = SCHRIFTEN[paket];
  if (!s) throw new Error(`Schrift '${f}' ist nicht in der Tabelle (bin/s1-migrieren.mjs)`);
  return { familie: s.familie, datei: `/fonts/${s.datei}`, gewicht: s.gewicht };
});

const r = ausClient(client, { schriften });
const schreibe = (rel, daten) => {
  const ziel = join(ordner, rel);
  if (existsSync(ziel) && !opt.ueberschreiben) { console.error(`${rel} gibt es schon (--ueberschreiben)`); process.exit(1); }
  mkdirSync(dirname(ziel), { recursive: true });
  writeFileSync(ziel, JSON.stringify(daten, null, 2) + "\n");
  console.log(`geschrieben: ${slug}/${rel}`);
};
schreibe("tenant.json", r.tenant);
for (const [pfad, s] of Object.entries(r.seiten)) schreibe(`inhalte/${pfad}.json`, s);
for (const [art, t] of Object.entries(r.rechtstexte)) schreibe(`rechtstexte/${art}.json`, t);
if (r.ausgelassen.length) console.log(`nicht übernommen:\n- ${r.ausgelassen.join("\n- ")}`);
