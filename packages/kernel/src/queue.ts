import { Client, type PoolClient } from "pg";
import type { PgBoss } from "pg-boss" with { "resolution-mode": "import" };
import type { Log } from "./http/host";
import type { Audit, Events, JobOptionen, Jobs, ModulKontext, ModulManifest } from "./manifest";

/**
 * Events zwischen Modulen und Jobs/Cron in Postgres mit pg-boss (Handoff k04). Kein Redis.
 *
 * Events: Modul schreibt per kernel.sende_event() in seine eigene Transaktion → kernel.outbox.
 * Der Verteiler (als mylib_kernel) liest die Outbox nach dem Commit, legt je Hörer einen Job in
 * `ev.<hoerer>.<event>` an und löscht die Zeile, beides in einer Transaktion. Zustellung mindestens einmal.
 */

export const QUEUE_SCHEMA = "kernel_queue";
export const evQueue = (hoerer: string, event: string) => `ev.${hoerer}.${event}`;
export const jobQueue = (modul: string, job: string) => `job.${modul}.${job}`;
const TOT = "kernel.tot";

export class EventFehler extends Error {
  override name = "EventFehler";
}

/** ctx.events eines Moduls. Prüft Name und Daten vor dem Schreiben. */
export function erstelleEvents(m: ModulManifest): Events {
  return {
    async senden(c: PoolClient, name: string, daten: unknown) {
      const schema = m.events?.sendet?.[name];
      if (!schema) throw new EventFehler(`Modul '${m.name}' sendet '${name}' nicht (fehlt in events.sendet)`);
      const geprueft = schema.parse(daten);
      await c.query("SELECT kernel.sende_event($1, $2::jsonb)", [name, JSON.stringify(geprueft ?? null)]);
    },
  };
}

/** ctx.audit (k07): schreibt über kernel.audit_log(), das Modul und Akteur selbst setzt. */
export const audit: Audit = {
  async log(c: PoolClient, e) {
    await c.query("SELECT kernel.audit_log($1, $2, $3, $4::jsonb)", [e.aktion, e.ziel ?? null, e.grund ?? null, JSON.stringify(e.details ?? {})]);
  },
};

/** Platzhalter, bis die Queue läuft (ohne DB gibt es keine Jobs). */
export function erstelleJobs(m: ModulManifest, boss: () => PgBoss | undefined): Jobs {
  return {
    async senden(name: string, daten: object = {}, opt: JobOptionen = {}) {
      if (!m.jobs?.[name]) throw new EventFehler(`Modul '${m.name}' hat keinen Job '${name}'`);
      const b = boss();
      if (!b) throw new EventFehler("Queue läuft nicht (Kernel ohne DB gestartet)");
      return b.send(jobQueue(m.name, name), daten, {
        ...(opt.schluessel === undefined ? {} : { singletonKey: opt.schluessel }),
        ...(opt.startNachSekunden === undefined ? {} : { startAfter: opt.startNachSekunden }),
      });
    },
  };
}

export interface QueueOptionen {
  /** Verbindung als mylib_kernel. */
  readonly kernelUrl: string;
  readonly module: readonly { manifest: ModulManifest; kontext: ModulKontext }[];
  readonly log: Log;
  readonly zeitzone?: string;
  /** Sicherheitsnetz, falls ein NOTIFY verloren geht. */
  readonly pollMs?: number;
}

export interface Queue {
  readonly boss: PgBoss;
  /** Verteilt sofort, was in der Outbox liegt (Tests, Start). Liefert die Anzahl verteilter Events. */
  verteilen(): Promise<number>;
  stoppen(): Promise<void>;
}

export async function starteQueue(opt: QueueOptionen): Promise<Queue> {
  const { PgBoss } = await import("pg-boss");
  const boss = new PgBoss({ connectionString: opt.kernelUrl, schema: QUEUE_SCHEMA, createSchema: false }) // Schema legt init.sql an; mylib_kernel darf keine Schemas anlegen;
  boss.on("error", (e: Error) => opt.log("error", "pg-boss", { fehler: e.message }));
  await boss.start();
  // Scheitert der Rest, müssen boss und Client wieder zu, sonst hält der Prozess offen.
  let c: Client | undefined;
  try {
    return await einrichten(boss, (x) => { c = x; });
  } catch (e) {
    await c?.end().catch(() => {});
    await boss.stop({ graceful: false, timeout: 1_000 }).catch(() => {});
    throw e;
  }

  async function einrichten(boss: PgBoss, merke: (c: Client) => void): Promise<Queue> {
  await boss.createQueue(TOT);

  const hoerer = new Map<string, string[]>(); // event → hörende Module
  for (const { manifest: m, kontext } of opt.module) {
    for (const [event, handler] of Object.entries(m.events?.hoert ?? {})) {
      const q = evQueue(m.name, event);
      await boss.createQueue(q, { retryLimit: 5, retryDelay: 5, retryBackoff: true, deadLetter: TOT });
      await boss.work(q, async (jobs) => {
        for (const j of jobs) await handler(j.data, kontext);
      });
      hoerer.set(event, [...(hoerer.get(event) ?? []), m.name]);
    }
    for (const [name, def] of Object.entries(m.jobs ?? {})) {
      const q = jobQueue(m.name, name);
      await boss.createQueue(q, { policy: def.policy ?? "standard", retryLimit: def.versuche ?? 3, retryDelay: 5, retryBackoff: true, deadLetter: TOT });
      await boss.work(q, async (jobs) => {
        for (const j of jobs) await def.handler(j.data, kontext);
      });
      if (def.cron) await boss.schedule(q, def.cron, null, { tz: opt.zeitzone ?? "Europe/Vienna" });
      else await boss.unschedule(q).catch(() => {});
    }
  }

  // Verteiler: eigener Client für LISTEN und die Verteil-Transaktion.
  const c = new Client({ connectionString: opt.kernelUrl });
  merke(c);
  c.on("error", (e) => opt.log("error", "Outbox-Verbindung verloren", { fehler: e.message }));
  await c.connect();
  let laeuft: Promise<number> | undefined;
  let nochmal = false;
  let gestoppt = false;

  async function einmal(): Promise<number> {
    let n = 0;
    for (;;) {
      await c.query("BEGIN");
      try {
        const { rows } = await c.query<{ id: string; name: string; daten: unknown }>(
          `DELETE FROM kernel.outbox WHERE id IN (SELECT id FROM kernel.outbox ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED)
           RETURNING id, name, daten`,
        );
        const db = { executeSql: (text: string, values?: unknown[]) => c.query(text, values as unknown[]) };
        for (const r of rows.sort((a, b) => Number(a.id) - Number(b.id))) {
          for (const h of hoerer.get(r.name) ?? []) await boss.send(evQueue(h, r.name), (r.daten ?? {}) as object, { db });
        }
        await c.query("COMMIT");
        n += rows.length;
        if (rows.length < 100) return n;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      }
    }
  }

  function verteilen(): Promise<number> {
    if (laeuft) { nochmal = true; return laeuft; }
    laeuft = (async () => {
      let summe = 0;
      do { nochmal = false; summe += await einmal(); } while (nochmal && !gestoppt);
      return summe;
    })().finally(() => { laeuft = undefined; });
    return laeuft;
  }
  const anstossen = () => { verteilen().catch((e: Error) => opt.log("error", "Outbox verteilen", { fehler: e.message })); };

  await c.query("LISTEN kernel_outbox");
  c.on("notification", anstossen);
  const timer = setInterval(anstossen, opt.pollMs ?? 5_000);
  timer.unref();
  await verteilen();

  return {
    boss,
    verteilen,
    async stoppen() {
      gestoppt = true;
      clearInterval(timer);
      await laeuft?.catch(() => 0);
      await c.end().catch(() => {});
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
  }
}
