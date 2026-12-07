import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpFehler } from "./http/fehler";
import { Strom, type Log, type Nutzer } from "./http/host";
import type { Route } from "./http/router";

/**
 * Echtzeit per SSE (Handoff k08, Chat Nachr. 39 Punkt 5; socket.io nur im Modul chat).
 * Ein Kanal pro Sitzung: GET /api/kernel/echtzeit. Module senden über ctx.echtzeit.an(ziel, event, daten).
 * Ein Prozess pro Mandant, darum kein Redis: alles im Speicher.
 * Reconnect: der Browser schickt Last-Event-ID, verpasste Events aus dem Puffer (letzte 1000) werden nachgeliefert.
 * Heartbeat alle 25 s; dabei wird die Sitzung neu geprüft (abgemeldet/gesperrt → Verbindung zu, Rechte neu).
 */

export type Ziel = { readonly nutzer: string } | { readonly recht: string };

interface Ereignis { readonly id: number; readonly ziel: Ziel; readonly event: string; readonly daten: string }

interface Verbindung {
  nutzer: Nutzer;
  readonly res: ServerResponse;
}

export interface EchtzeitOptionen {
  readonly authentifiziere: (req: IncomingMessage) => Promise<Nutzer | null>;
  readonly log: Log;
  readonly herzschlagMs?: number;
  readonly puffer?: number;
}

const passt = (z: Ziel, n: Nutzer) => ("nutzer" in z ? z.nutzer === n.id : n.rechte.has(z.recht));

export class Echtzeit {
  readonly #verbindungen = new Set<Verbindung>();
  readonly #puffer: Ereignis[] = [];
  #id = 0;
  readonly #max: number;
  readonly #herzschlagMs: number;

  constructor(private readonly opt: EchtzeitOptionen) {
    this.#max = opt.puffer ?? 1000;
    this.#herzschlagMs = opt.herzschlagMs ?? 25_000;
  }

  get anzahl(): number {
    return this.#verbindungen.size;
  }

  /** Schickt an alle passenden offenen Verbindungen und merkt sich das Event für Reconnects. Liefert die Event-ID. */
  an(ziel: Ziel, event: string, daten: unknown): number {
    if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/.test(event)) throw new Error(`Eventname ungültig: ${event}`);
    const e: Ereignis = { id: ++this.#id, ziel, event, daten: JSON.stringify(daten ?? null) };
    this.#puffer.push(e);
    if (this.#puffer.length > this.#max) this.#puffer.shift();
    for (const v of this.#verbindungen) if (passt(ziel, v.nutzer)) schreibe(v.res, e);
    return e.id;
  }

  route(): Route {
    return {
      methode: "GET", pfad: "/api/kernel/echtzeit", oeffentlich: true, klasse: "echtzeit",
      handler: (a) => {
        if (!a.nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const roh = a.req.headers["last-event-id"];
        const letzte = typeof roh === "string" && /^\d{1,15}$/.test(roh) ? Number(roh) : undefined;
        return new Strom((res, signal) => this.#lauf(a.req, res, a.nutzer!, letzte, signal));
      },
    };
  }

  async #lauf(req: IncomingMessage, res: ServerResponse, nutzer: Nutzer, letzte: number | undefined, signal: AbortSignal): Promise<void> {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    const v: Verbindung = { nutzer, res };
    // Erst nachliefern, dann eintragen: kein Event doppelt, keins verloren (alles synchron).
    if (letzte !== undefined) for (const e of this.#puffer) if (e.id > letzte && passt(e.ziel, nutzer)) schreibe(res, e);
    this.#verbindungen.add(v);
    await new Promise<void>((fertig) => {
      const ende = () => { clearInterval(herz); this.#verbindungen.delete(v); signal.removeEventListener("abort", zu); fertig(); };
      // Beim Stoppen auch den Socket schließen, sonst wartet server.close() auf die Keep-Alive-Verbindung.
      const zu = () => { res.end(() => res.socket?.destroy()); };
      const herz = setInterval(() => {
        this.opt.authentifiziere(req).then((n) => {
          if (!n || n.id !== v.nutzer.id) { res.end(); return; }
          v.nutzer = n;
          res.write(": ping\n\n");
        }).catch((e: Error) => { this.opt.log("warn", "Echtzeit: Sitzung prüfen fehlgeschlagen", { fehler: e.message }); });
      }, this.#herzschlagMs);
      herz.unref();
      res.on("close", ende);
      if (signal.aborted) zu(); else signal.addEventListener("abort", zu, { once: true });
    });
  }
}

function schreibe(res: ServerResponse, e: Ereignis): void {
  // Ohne `event:`-Zeile: der Browser bekommt alles über onmessage und verteilt selbst (auch nach Muster wie *.alarm).
  res.write(`id: ${e.id}\ndata: {"event":"${e.event}","daten":${e.daten}}\n\n`);
}

/** ctx.echtzeit eines Moduls: nur Events mit eigenem Präfix. */
export interface EchtzeitKontext {
  /** z. B. an({ recht: "bestellung.admin" }, "bestellung.alarm", {...}) oder an({ nutzer: id }, "chat.neu", {...}). */
  an(ziel: Ziel, event: string, daten: unknown): void;
}

export function erstelleEchtzeit(m: { name: string }, e: Echtzeit): EchtzeitKontext {
  return {
    an(ziel, event, daten) {
      if (!event.startsWith(`${m.name}.`)) throw new Error(`Modul '${m.name}' darf Echtzeit-Event '${event}' nicht senden (Präfix '${m.name}.')`);
      e.an(ziel, event, daten);
    },
  };
}
