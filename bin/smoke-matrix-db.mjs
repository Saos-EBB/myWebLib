#!/usr/bin/env node
// Smoke einer Kernel-tenant.json gegen eine echte Datenbank (Teil von bin/smoke-matrix.sh, U-app): legt mit packages/kernel/dist/testdb.js
// eine frische DB an (init.sql + superuser.sql der aktiven Module, Erweiterungen pgvector/PostGIS müssen im Image sein), startet die
// Smoke-CLI damit und räumt DB und Rollen wieder ab. Braucht KERNEL_TEST_PG (Superuser-URL einer eigenen Test-Instanz, nie einer echten).
//   node bin/smoke-matrix-db.mjs <clients/<slug>/tenant.json>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const datei = process.argv[2];
if (!datei || !process.env.KERNEL_TEST_PG) { console.error("Aufruf: KERNEL_TEST_PG=<url> node bin/smoke-matrix-db.mjs <tenant.json>"); process.exit(2); }
const { testDb } = createRequire(import.meta.url)(join(wurzel, "packages/kernel/dist/testdb.js"));
const tenant = JSON.parse(readFileSync(datei, "utf8"));
const rollen = Object.keys(tenant.module ?? {}).filter((m) => /^[a-z][a-z0-9-]{0,40}$/.test(m)).map((m) => m.replace(/-/g, "_"));
// Rollen heißen wie die Module, Bindestriche werden Unterstriche (web-kit → web_kit)
const db = await testDb(`smoke_${Date.now().toString(36)}`, rollen);
let code = 1;
try {
  const r = spawnSync(process.execPath, [join(wurzel, "packages/kernel/dist/smoke-cli.js"), "--tenant", resolve(datei), "--module", join(wurzel, "bin/kernel-module.mjs")], {
    stdio: "inherit",
    env: { ...process.env, KERNEL_MIGRATOR_URL: db.db.migratorUrl, KERNEL_MODUL_URL: db.db.modulUrl, KERNEL_URL: db.db.kernelUrl, KERNEL_DB_MODULE_SECRET: db.db.moduleSecret },
  });
  code = r.status ?? 1;
} finally {
  await db.abraeumen();
}
process.exit(code);
