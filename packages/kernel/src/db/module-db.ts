import { Pool, type PoolClient } from "pg";
import { modulePassword } from "./passwords";
import { pruefeName, schemaName } from "../module";

export interface ModuleDbOptions {
  /** Basis-URL ohne Benutzer und Passwort, z. B. postgres://db:5432/shop. */
  readonly url: string;
  readonly module: string;
  readonly moduleSecret: string;
  readonly poolSize?: number;
}

/**
 * DB-Zugang eines Moduls: eigener Pool als Rolle <modul>, search_path auf das eigene Schema.
 * tx(userId, fn) setzt app.user_id per set_config(..., true) (gilt nur in dieser tx, lesbar über
 * kernel.current_user_id()). Ein tx in einem tx gibt es nicht: fn bekommt den Client und nutzt nur ihn.
 */
export class ModuleDb {
  private readonly pool: Pool;

  constructor(opts: ModuleDbOptions) {
    if (pruefeName(opts.module)) throw new Error(`Modulname '${opts.module}' ungültig`);
    const role = schemaName(opts.module);
    const url = new URL(opts.url);
    url.username = role;
    url.password = modulePassword(opts.moduleSecret, role);
    this.pool = new Pool({ connectionString: url.toString(), max: opts.poolSize ?? 3, options: `-c search_path=${role}` });
    // Bricht eine ruhende Verbindung weg (DB-Neustart), wirft pg sonst einen unbehandelten Fehler und beendet den Prozess.
    this.pool.on("error", (e) => console.error(`[kernel] DB-Verbindung von Modul ${opts.module} verloren: ${e.message}`));
  }

  async tx<T>(userId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    let broken: Error | undefined;
    try {
      // BEGIN und app.user_id in einem Round-Trip (einfaches Protokoll, Wert als Literal): spart je Schreib-Transaktion eine
      // Rundreise (Lasttest-Eval 2026-12: Beitrag posten machte 8 Round-Trips, BEGIN und set_config getrennt).
      await c.query(userId === null ? "BEGIN" : `BEGIN; SELECT set_config('app.user_id', ${c.escapeLiteral(userId)}, true)`);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch((r: Error) => { broken = r; });
      throw e;
    } finally {
      // Kaputte Verbindung nicht zurück in den Pool geben
      c.release(broken);
    }
  }

  async end(): Promise<void> {
    await this.pool.end();
  }
}
