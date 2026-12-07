import { Antwort } from "./http/host";
import type { Route } from "./http/router";
import type { GeladenesModul } from "./kernel";

/**
 * Smoke-Runner (Handoff k14 Schritt 1, Chat Nachr. 27): jedes aktive Modul liefert `smoke(ctx)`,
 * der Kernel führt alle der Reihe nach aus. Ein rotes Modul = Deploy fehlgeschlagen.
 */

export interface SmokeErgebnis {
  readonly modul: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly fehler?: string;
}

export interface SmokeBericht {
  readonly ok: boolean;
  readonly ergebnisse: readonly SmokeErgebnis[];
}

/** Pro Modul höchstens so lange, dann rot. */
export const SMOKE_TIMEOUT_MS = 10_000;

export async function fuehreSmokeAus(module: readonly GeladenesModul[], timeoutMs = SMOKE_TIMEOUT_MS): Promise<SmokeBericht> {
  const ergebnisse: SmokeErgebnis[] = [];
  for (const { manifest: m, kontext } of module) {
    const start = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        m.smoke(kontext),
        new Promise((_, nein) => { timer = setTimeout(() => nein(new Error(`Zeitüberschreitung nach ${timeoutMs} ms`)), timeoutMs); }),
      ]);
      ergebnisse.push({ modul: m.name, ok: true, ms: Math.round(performance.now() - start) });
    } catch (e) {
      ergebnisse.push({ modul: m.name, ok: false, ms: Math.round(performance.now() - start), fehler: e instanceof Error ? e.message : String(e) });
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: ergebnisse.every((e) => e.ok), ergebnisse };
}

/** POST /api/kernel/smoke, Recht kernel.admin: 200 grün, 503 rot, Körper = Bericht. */
export function smokeRoute(lauf: () => Promise<SmokeBericht>): Route {
  return {
    methode: "POST", pfad: "/api/kernel/smoke", recht: "kernel.admin",
    handler: async () => {
      const b = await lauf();
      return b.ok ? b : new Antwort(503, b);
    },
  };
}

export function smokeText(b: SmokeBericht): string {
  return b.ergebnisse.map((e) => `${e.ok ? "OK  " : "ROT "} ${e.modul} (${e.ms} ms)${e.fehler ? `: ${e.fehler}` : ""}`).join("\n");
}
