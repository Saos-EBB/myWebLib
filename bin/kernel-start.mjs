#!/usr/bin/env node
// Startet den Kernel mit den Modulen aus einer tenant.json (Anleitung: docs/starten.md).
//   node bin/kernel-start.mjs --tenant <slug|pfad> [--port 8790] [--host 127.0.0.1] [--ohne-db]
// --host / KERNEL_HOST: Adresse zum Lauschen, Standard 127.0.0.1; im Container 0.0.0.0, damit Caddy den Kernel erreicht.
// Aktiv sind nur die Module unter "module" in der tenant.json; konto und dsgvo laufen immer.
// Vorher bauen: npm run build:packages && for d in module/*/; do npm run build -w "$d"; done
// DB aus der Umgebung wie die Smoke-CLI: KERNEL_MIGRATOR_URL, KERNEL_MODUL_URL, KERNEL_URL, KERNEL_DB_MODULE_SECRET.
// Optional: KERNEL_ORIGINS (Komma-Liste für schreibende Browser-Anfragen), SETUP_TOKEN, KERNEL_ALTCHA_SCHLUESSEL.
import { parseArgs } from "node:util";
import kernel from "../packages/kernel/dist/index.js";
import { manifeste } from "./kernel-module.mjs";

const { ladeKernel, leseTenant, erstelleHost, KernelStartFehler } = kernel;
const a = parseArgs({ options: { tenant: { type: "string" }, port: { type: "string" }, host: { type: "string" }, "ohne-db": { type: "boolean" } } }).values;
if (!a.tenant) { console.error("Aufruf: node bin/kernel-start.mjs --tenant <slug|pfad> [--port 8790] [--host 127.0.0.1] [--ohne-db]"); process.exit(2); }
const tenantPfad = /[/\\]|\.json$/.test(a.tenant) ? a.tenant : `clients/${a.tenant}/tenant.json`;
const env = process.env;

let db;
if (!a["ohne-db"]) {
  const fehlt = ["KERNEL_MIGRATOR_URL", "KERNEL_MODUL_URL", "KERNEL_URL", "KERNEL_DB_MODULE_SECRET"].filter((n) => !env[n]);
  if (fehlt.length) { console.error(`Umgebung fehlt: ${fehlt.join(", ")} (oder --ohne-db)`); process.exit(2); }
  db = { migratorUrl: env.KERNEL_MIGRATOR_URL, modulUrl: env.KERNEL_MODUL_URL, kernelUrl: env.KERNEL_URL, moduleSecret: env.KERNEL_DB_MODULE_SECRET };
}

let k;
try {
  k = await ladeKernel({ manifeste, tenant: await leseTenant(tenantPfad), env, db, queue: !!db });
} catch (e) {
  console.error(e instanceof KernelStartFehler ? e.message : `${tenantPfad}: ${e.message}`);
  process.exit(2);
}
const kernelHost = a.host ?? env.KERNEL_HOST ?? "127.0.0.1";
const host = erstelleHost({
  router: k.router, authentifiziere: k.authentifiziere, altcha: k.altcha,
  erlaubteOrigins: (env.KERNEL_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
});
host.beiStopp(() => k.stoppen());
const { port } = await host.starten(Number(a.port ?? env.KERNEL_PORT ?? 8790), kernelHost);
console.log(`Kernel läuft auf http://${kernelHost}:${port} mit: ${k.module.map((m) => m.manifest.name).join(", ")}`);
const stopp = async () => { await host.stoppen(); process.exit(0); };
process.on("SIGTERM", stopp);
process.on("SIGINT", stopp);
