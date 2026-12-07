// Alle Modul-Manifeste aus module/*/dist (Handoff k14 Schritt 3). Für `npm run smoke -- --module bin/kernel-module.mjs`.
// Liest die Ordner, keine Liste zu pflegen. Vorher bauen: npm run build --workspaces --if-present (oder bin/smoke-matrix.sh).
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..", "module");
export const manifeste = [];
for (const n of readdirSync(wurzel).sort()) {
  const datei = join(wurzel, n, "dist", "index.js");
  if (!existsSync(datei)) throw new Error(`module/${n} nicht gebaut (${datei} fehlt)`);
  const m = (await import(pathToFileURL(datei).href)).default;
  manifeste.push(m?.default ?? m);
}
