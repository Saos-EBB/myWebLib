import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

/**
 * Nur für Tests: legt eine leere DB mit init.sql an (KERNEL_TEST_PG = Superuser-URL). Rollen gelten für die ganze
 * Instanz, darum laufen die Testdateien nacheinander (--test-concurrency=1) und räumen ihre Rollen selbst ab.
 */
export const TEST_PG = process.env.KERNEL_TEST_PG;
export const SECRET = "s".repeat(40);

export async function admin(sql: string, db = "postgres") {
  const u = new URL(TEST_PG!); u.pathname = `/${db}`;
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
}

export interface TestDb {
  readonly db: { migratorUrl: string; modulUrl: string; moduleSecret: string; kernelUrl: string };
  abraeumen(): Promise<void>;
}

/**
 * `fakes`: Rollen, deren Modul im Test ein Fake ohne Migrationen ist (gleicher Name wie das echte Modul). Für sie
 * läuft kein `sql/superuser.sql` des echten Moduls (z. B. Fake-`orte` braucht kein PostGIS).
 */
export async function testDb(name: string, rollen: readonly string[], opt: { fakes?: readonly string[] } = {}): Promise<TestDb> {
  // Kernel-Module (konto, dsgvo) laufen immer mit und brauchen ihre Rollen.
  const alle = [...new Set([...rollen, "konto", "dsgvo"]), "mylib_kernel", "mylib_migrator"];
  const weg = async () => {
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    for (const r of alle) await admin(`DROP ROLE IF EXISTS ${r}`);
  };
  await weg();
  await admin(`CREATE DATABASE ${name}`);
  const u = new URL(TEST_PG!); u.pathname = `/${name}`;
  const r = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-v", "migrator_pw=mig", "-v", "kernel_pw=ker", "-d", u.toString(), "-f", join(__dirname, "..", "db", "init.sql")], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  // Module mit sql/superuser.sql (nur CREATE EXTENSION): wie im Betrieb einmalig als Superuser, nach init.sql.
  // Der Ordner liegt wie bei den Migrationen unter module/<name>/sql (hier vom Kernel aus gefunden).
  for (const m of rollen) {
    if (opt.fakes?.includes(m)) continue;
    const datei = join(__dirname, "..", "..", "..", "module", m, "sql", "superuser.sql");
    if (!existsSync(datei)) continue;
    const e = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-d", u.toString(), "-f", datei], { encoding: "utf8" });
    // Abbruch räumt DB und Rollen ab, sonst blockieren sie die nächste Testdatei (Rollen gelten instanzweit).
    if (e.status !== 0) { await weg(); throw new Error(e.stderr); }
  }
  const basis = new URL(u); basis.username = ""; basis.password = "";
  const als = (n: string, pw: string) => { const x = new URL(basis); x.username = n; x.password = pw; return x.toString(); };
  return {
    db: { migratorUrl: als("mylib_migrator", "mig"), modulUrl: basis.toString(), moduleSecret: SECRET, kernelUrl: als("mylib_kernel", "ker") },
    abraeumen: weg,
  };
}
