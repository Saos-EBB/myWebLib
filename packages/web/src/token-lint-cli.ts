// node dist/token-lint-cli.js <ordner|datei>…  Exit 1 bei Verstößen. Prüft .css und .tsx (ohne .test.tsx).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pruefeTokens } from "./token-lint.js";

function dateien(pfad: string): string[] {
  if (statSync(pfad).isFile()) return [pfad];
  return readdirSync(pfad, { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules" || e.name === "dist" ? [] : e.isDirectory() ? dateien(join(pfad, e.name)) : [join(pfad, e.name)]);
}

const alle = process.argv.slice(2).flatMap(dateien).filter((d) => (d.endsWith(".css") || d.endsWith(".tsx")) && !d.endsWith(".test.tsx"));
const fehler = alle.flatMap((d) => pruefeTokens(d, readFileSync(d, "utf8")));
for (const f of fehler) console.error(f);
console.log(`token-lint: ${alle.length} Dateien, ${fehler.length} Verstöße`);
process.exit(fehler.length ? 1 : 0);
