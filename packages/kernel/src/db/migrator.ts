import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { quoteIdent } from "./ident";
import { modulePassword, PASSWORD_FORMAT } from "./passwords";
import { pruefeName, schemaName } from "../module";

/**
 * Fester, beliebiger Schlüssel für pg_advisory_lock: starten zwei Instanzen, migriert nur eine.
 * Sitzungs-Lock (nicht xact), weil er über viele Transaktionen (eine pro Datei) gehalten wird.
 */
export const LOCK_KEY = "7871707153820148052";

export const KERNEL_MIGRATIONS = join(__dirname, "..", "..", "db", "kernel");

export interface MigrateModule {
  readonly name: string;
  /** Ordner mit 001.sql, 002.sql, …; fehlt er, hat das Modul keine Tabellen. */
  readonly migrations?: string;
}

export interface MigrateOptions {
  /** Verbindung als mylib_migrator. */
  readonly url: string;
  readonly moduleSecret: string;
  /** In Startreihenfolge (Ergebnis von resolve). */
  readonly modules: readonly MigrateModule[];
  readonly log?: (line: string) => void;
}

interface Migration {
  readonly version: number;
  readonly description: string;
  readonly checksum: string;
  readonly sql: string;
  readonly path: string;
}

export class MigrationError extends Error {
  override name = "MigrationError";
}

/** Rollen des Kernels selbst. Modul-Rollen heißen wie das Modul (Migrationen schreiben GRANT … TO <modul>). */
export const MIGRATOR_ROLE = "mylib_migrator";
export const KERNEL_ROLE = "mylib_kernel";

/**
 * Migriert erst den Kernel, dann jedes Modul in Startreihenfolge. Pro Modul: Login-Rolle <modul>
 * (NOINHERIT, Passwort per HMAC, bei jedem Start neu gesetzt), Schema <modul>, dann 001.sql, 002.sql, …
 * bis zur ersten Lücke. Jede Datei in eigener tx mit search_path nur auf das Modul-Schema, SHA-256 in
 * kernel.migrations. Geänderte oder verschwundene Datei = Abbruch. Vorbild: yb-java Migrator.java.
 */
export async function migrate(opts: MigrateOptions): Promise<void> {
  const log = opts.log ?? (() => {});
  const c = new Client({ connectionString: opts.url });
  await c.connect();
  try {
    await c.query("SELECT pg_advisory_lock($1::bigint)", [LOCK_KEY]);
    try {
      await c.query("CREATE SCHEMA IF NOT EXISTS kernel");
      await c.query(`CREATE TABLE IF NOT EXISTS kernel.migrations (
        module      text        NOT NULL,
        version     int         NOT NULL,
        checksum    text        NOT NULL,
        description text        NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (module, version))`);
      await migrateOne(c, "kernel", KERNEL_MIGRATIONS, log);
      for (const m of opts.modules) {
        if (pruefeName(m.name)) throw new MigrationError(`Modulname '${m.name}' ungültig`);
        // Rolle und Schema heißen wie das Modul, mit _ statt - (module.ts schemaName).
        await setUpModule(c, schemaName(m.name), opts.moduleSecret);
        await migrateOne(c, schemaName(m.name), m.migrations, log);
      }
    } finally {
      // Ist die Verbindung tot, ist der Lock ohnehin weg; der eigentliche Fehler soll nicht verdeckt werden.
      await c.query("SELECT pg_advisory_unlock($1::bigint)", [LOCK_KEY]).catch(() => {});
    }
  } finally {
    await c.end().catch(() => {});
  }
}

async function setUpModule(c: Client, module: string, secret: string): Promise<void> {
  const role = module;
  const r = quoteIdent(role);
  const s = quoteIdent(module);
  const existing = await c.query(
    `SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolname IN ($2, $3)
            OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AS bad
       FROM pg_roles r WHERE rolname = $1`,
    [role, MIGRATOR_ROLE, KERNEL_ROLE],
  );
  if (existing.rows.length === 0) await c.query(`CREATE ROLE ${r} LOGIN NOINHERIT`);
  else if (existing.rows[0].bad) throw new MigrationError(`Modul '${module}': Rolle ${role} existiert schon und ist privilegiert, Mitglied einer anderen Rolle oder eine Kernel-Rolle`);
  const pw = modulePassword(secret, role);
  if (!PASSWORD_FORMAT.test(pw)) throw new MigrationError(`Passwort für ${role} hat ein unerwartetes Format`);
  await c.query(`ALTER ROLE ${r} WITH LOGIN NOINHERIT PASSWORD '${pw}'`);
  const db = (await c.query("SELECT current_database() AS d")).rows[0].d as string;
  await c.query(`GRANT CONNECT ON DATABASE ${quoteIdent(db)} TO ${r}`);
  await c.query(`CREATE SCHEMA IF NOT EXISTS ${s}`);
  await c.query(`GRANT USAGE ON SCHEMA ${s} TO ${r}`);
  await c.query(`GRANT USAGE ON SCHEMA kernel TO ${r}`);
  await c.query(`GRANT EXECUTE ON FUNCTION kernel.sende_event(text, jsonb) TO ${r}`);
  await c.query(`GRANT EXECUTE ON FUNCTION kernel.mail_einreihen(text, text, text, jsonb) TO ${r}`);
  await c.query(`GRANT EXECUTE ON FUNCTION kernel.audit_log(text, text, text, jsonb) TO ${r}`);
}

async function migrateOne(c: Client, module: string, dir: string | undefined, log: (l: string) => void): Promise<void> {
  const files = dir ? load(module, dir) : [];
  const applied = new Map<number, string>(
    (await c.query("SELECT version, checksum FROM kernel.migrations WHERE module = $1", [module])).rows.map((r) => [r.version, r.checksum]),
  );
  for (const [version, checksum] of applied) {
    const f = files[version - 1];
    if (!f) throw new MigrationError(`Migration ${module}/${pad(version)} ist eingetragen, aber die Datei fehlt`);
    if (f.checksum !== checksum) throw new MigrationError(`Migration ${module}/${pad(version)} wurde nach dem Anwenden geändert (Checksumme weicht ab)`);
  }
  for (const m of files) {
    if (applied.has(m.version)) continue;
    await c.query("BEGIN");
    try {
      await c.query(`SET LOCAL search_path = ${quoteIdent(module)}`);
      await c.query(m.sql);
      await c.query("INSERT INTO kernel.migrations (module, version, checksum, description) VALUES ($1, $2, $3, $4)",
        [module, m.version, m.checksum, m.description]);
      await c.query("COMMIT");
      log(`Migration ${module}/${pad(m.version)}: ${m.description}`);
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw new MigrationError(`Migration ${module}/${pad(m.version)} fehlgeschlagen: ${(e as Error).message}`);
    }
  }
}

/** 001.sql, 002.sql, … bis eine Nummer fehlt. Erste Zeile muss "-- Beschreibung" sein. */
function load(module: string, dir: string): Migration[] {
  const out: Migration[] = [];
  for (let v = 1; ; v++) {
    const path = join(dir, `${pad(v)}.sql`);
    if (!existsSync(path)) return out;
    const bytes = readFileSync(path);
    const sql = bytes.toString("utf8");
    const first = sql.split(/\r?\n/, 1)[0];
    if (!first.startsWith("--")) throw new MigrationError(`${module}/${pad(v)}.sql: erste Zeile muss ein Kommentar mit der Beschreibung sein`);
    out.push({ version: v, description: first.slice(2).trim(), checksum: createHash("sha256").update(bytes).digest("hex"), sql, path });
  }
}

function pad(v: number): string {
  return String(v).padStart(3, "0");
}
