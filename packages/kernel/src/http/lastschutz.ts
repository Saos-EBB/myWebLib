import { HttpFehler } from "./fehler";

/**
 * Lastschutz für alle Module gleich (Handoff k13). Ein Prozess pro Mandant, darum alles im Speicher, kein Redis.
 * Vorbilder: Reusable lastabwurf-503, routenklassen-schotten, fehlerbremse-circuit-breaker.
 */

export interface Lastschutz {
  /** Routenklasse → höchstens so viele gleichzeitige Anfragen. Voll → sofort 503. "standard" gilt ohne Angabe. */
  readonly schotten: Readonly<Record<string, number>>;
  /** Hängt die Event-Loop länger, werden neue Anfragen mit 503 abgewiesen, bis sie wieder läuft. */
  readonly maxLagMs: number;
  readonly messIntervallMs: number;
}

export const STANDARD_LASTSCHUTZ: Lastschutz = { schotten: { standard: 200, echtzeit: 2000 }, maxLagMs: 500, messIntervallMs: 100 };

/** Misst, wie spät ein Timer feuert. Ein später Timer = die Loop war blockiert. */
export function lastmesser(intervallMs: number): { lagMs(): number; stoppen(): void } {
  let erwartet = performance.now() + intervallMs;
  let lag = 0;
  const t = setInterval(() => {
    const jetzt = performance.now();
    lag = Math.max(0, jetzt - erwartet);
    erwartet = jetzt + intervallMs;
  }, intervallMs);
  t.unref();
  return {
    // Läuft der Timer gerade zu spät, ist die Loop jetzt blockiert: auch das zählt.
    lagMs: () => Math.max(lag, performance.now() - erwartet),
    stoppen: () => clearInterval(t),
  };
}

export interface FehlerbremseOptionen {
  /** So viele Fehler in Folge öffnen die Bremse. */
  readonly schwelle?: number;
  /** So lange wird nicht mehr aufgerufen, danach ein Probeaufruf. */
  readonly pauseMs?: number;
  readonly jetzt?: () => number;
}

/**
 * Circuit-Breaker für externe Dienste (SMTP, Zahlungsanbieter, LLM-Host): fällt der Dienst aus,
 * warten Anfragen nicht jedes Mal in den Timeout, sondern bekommen sofort 503.
 * Geschlossen → (schwelle Fehler) → offen → (pauseMs) → ein Probeaufruf: ok = geschlossen, Fehler = wieder offen.
 */
export class Fehlerbremse {
  readonly #schwelle: number;
  readonly #pauseMs: number;
  readonly #jetzt: () => number;
  #fehler = 0;
  #offenBis = 0;
  #probe = false;

  constructor(readonly name: string, opt: FehlerbremseOptionen = {}) {
    this.#schwelle = opt.schwelle ?? 5;
    this.#pauseMs = opt.pauseMs ?? 30_000;
    this.#jetzt = opt.jetzt ?? Date.now;
  }

  get zustand(): "geschlossen" | "offen" | "probe" {
    if (this.#fehler < this.#schwelle) return "geschlossen";
    return this.#jetzt() < this.#offenBis || this.#probe ? "offen" : "probe";
  }

  async aufruf<T>(fn: () => Promise<T>): Promise<T> {
    const z = this.zustand;
    if (z === "offen") throw new HttpFehler("ueberlastet", `${this.name} ist gerade nicht erreichbar`);
    if (z === "probe") this.#probe = true;
    try {
      const r = await fn();
      this.#fehler = 0;
      return r;
    } catch (e) {
      this.#fehler++;
      if (this.#fehler >= this.#schwelle) this.#offenBis = this.#jetzt() + this.#pauseMs;
      throw e;
    } finally {
      if (z === "probe") this.#probe = false;
    }
  }
}
