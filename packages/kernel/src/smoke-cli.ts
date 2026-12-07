import { resolve as pfadAuf } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ladeKernel, leseTenant, KernelStartFehler, type LadeOptionen } from "./kernel";
import type { ModulManifest } from "./manifest";
import { smokeText } from "./smoke";

/**
 * npm run smoke -- --tenant <slug|pfad> --module <datei> [--ohne-db] [--timeout <ms>]
 *
 * Lädt den Kernel wie die App (gleiche tenant.json, gleiche DB, ohne Queue-Worker) und führt smoke()
 * aller aktiven Module aus. Exit 0 grün, 1 rot, 2 Aufruf oder Start kaputt (Handoff k14, Chat Nachr. 27).
 *
 * --module: Datei, die `manifeste` (oder default) als Array von defineModul(...) exportiert.
 * DB aus der Umgebung: KERNEL_MIGRATOR_URL, KERNEL_MODUL_URL, KERNEL_URL, KERNEL_DB_MODULE_SECRET.
 */

const AUFRUF = "Aufruf: npm run smoke -- --tenant <slug|pfad> --module <datei> [--ohne-db] [--timeout <ms>]";

export async function smokeCli(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, aus: (z: string) => void): Promise<number> {
  let a;
  try {
    a = parseArgs({ args: [...argv], options: { tenant: { type: "string" }, module: { type: "string" }, "ohne-db": { type: "boolean" }, timeout: { type: "string" } } }).values;
  } catch (e) {
    aus(`${(e as Error).message}\n${AUFRUF}`);
    return 2;
  }
  if (!a.tenant || !a.module) { aus(AUFRUF); return 2; }
  const tenantPfad = /[/\\]|\.json$/.test(a.tenant) ? a.tenant : `clients/${a.tenant}/tenant.json`;

  let db: LadeOptionen["db"];
  if (!a["ohne-db"]) {
    const fehlt = ["KERNEL_MIGRATOR_URL", "KERNEL_MODUL_URL", "KERNEL_URL", "KERNEL_DB_MODULE_SECRET"].filter((n) => !env[n]);
    if (fehlt.length) { aus(`Umgebung fehlt: ${fehlt.join(", ")} (oder --ohne-db)`); return 2; }
    db = { migratorUrl: env.KERNEL_MIGRATOR_URL!, modulUrl: env.KERNEL_MODUL_URL!, kernelUrl: env.KERNEL_URL!, moduleSecret: env.KERNEL_DB_MODULE_SECRET! };
  }

  let manifeste: ModulManifest<any>[];
  try {
    const mod = (await import(pathToFileURL(pfadAuf(a.module)).href)) as { manifeste?: unknown; default?: unknown };
    const liste = mod.manifeste ?? mod.default;
    if (!Array.isArray(liste)) { aus(`${a.module} exportiert kein Array 'manifeste'`); return 2; }
    manifeste = liste;
  } catch (e) {
    aus(`${a.module}: ${(e as Error).message}`);
    return 2;
  }

  let kernel;
  try {
    kernel = await ladeKernel({ manifeste, tenant: await leseTenant(tenantPfad), env, db, queue: false, log: () => {} });
  } catch (e) {
    aus(e instanceof KernelStartFehler ? e.message : `${tenantPfad}: ${(e as Error).message}`);
    return 2;
  }
  try {
    const b = await kernel.smoke(a.timeout ? Number(a.timeout) : undefined);
    aus(smokeText(b));
    aus(b.ok ? "Smoke grün" : "Smoke ROT");
    return b.ok ? 0 : 1;
  } finally {
    await kernel.stoppen();
  }
}

if (require.main === module) {
  smokeCli(process.argv.slice(2), process.env, (z) => console.log(z)).then((code) => { process.exitCode = code; });
}
