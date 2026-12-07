import type { ZodType } from "zod";
import type { IncomingMessage } from "node:http";
import type { Anfrage } from "./host";

export const METHODEN = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Methode = (typeof METHODEN)[number];

/**
 * Eine Route. Genau eins von `recht` oder `oeffentlich` ist Pflicht: so kann es keine Route geben,
 * die aus Versehen ohne Login erreichbar ist (Reusable testing/…/test-jede-route-braucht-login,
 * hier schon beim Registrieren erzwungen).
 */
export interface Route<Q = unknown, B = unknown> {
  readonly methode: Methode;
  /** Nur feste Segmente und `:name`. Keine Regex (Chat Nachr. 23: path-to-regexp-Lücke). */
  readonly pfad: string;
  readonly recht?: string;
  readonly oeffentlich?: true;
  readonly query?: ZodType<Q>;
  /** Ohne Schema nimmt die Route keinen Body an. JSON ist der einzige Medientyp. */
  readonly body?: ZodType<B>;
  /** Schott (k13): eigenes Limit für gleichzeitige Anfragen, z. B. "export" oder "webhook". Standard "standard". */
  readonly klasse?: string;
  /** k13: höchstens `max` Anfragen je Browser-Adresse in `fensterSek`, sonst 429 mit Retry-After. */
  readonly rate?: { readonly max: number; readonly fensterSek: number };
  /** k13: öffentliches Formular, verlangt eine gültige Altcha-Lösung im Header `X-Altcha` (einmalig). */
  readonly altcha?: true;
  /** k13: eingehender Webhook. Prüft die Signatur über den rohen Body, wirft bei Fehler (→ 400 `signatur`). Nur POST. */
  readonly webhook?: (roh: Buffer, req: IncomingMessage) => void | Promise<void>;
  /**
   * Datei-Upload: der Body kommt ungeparst als `Buffer` in `body` (nicht leer), höchstens `maxBytes` (ersetzt das
   * globale Limit für diese Route). Mit `typen` muss der Content-Type einer davon sein, sonst 415. Nur POST/PUT,
   * nicht zusammen mit `body` oder `webhook`. Der Typ im Header ist nur ein Hinweis: der Inhalt muss das Modul prüfen.
   */
  readonly roh?: { readonly maxBytes: number; readonly typen?: readonly string[] };
  readonly handler: (a: Anfrage<Q, B>) => unknown | Promise<unknown>;
}

const SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;
const PARAM = /^:[a-z][a-zA-Z0-9]*$/;

interface Eintrag {
  readonly route: Route<any, any>;
  readonly teile: readonly string[];
  readonly params: number;
}

export interface Treffer {
  readonly route: Route<any, any>;
  readonly params: Readonly<Record<string, string>>;
}

export class RoutenFehler extends Error {
  override name = "RoutenFehler";
}

function zerlege(pfad: string): string[] {
  if (pfad === "/") return [];
  if (!pfad.startsWith("/") || pfad.endsWith("/")) throw new RoutenFehler(`Pfad muss mit / beginnen und darf nicht mit / enden: ${pfad}`);
  return pfad.slice(1).split("/");
}

export class Router {
  readonly #eintraege: Eintrag[] = [];

  add<Q, B>(route: Route<Q, B>): this {
    if (!METHODEN.includes(route.methode)) throw new RoutenFehler(`Methode nicht erlaubt: ${route.methode}`);
    if ((route.recht === undefined) === (route.oeffentlich !== true)) {
      throw new RoutenFehler(`${route.methode} ${route.pfad}: genau eins von recht oder oeffentlich angeben`);
    }
    if (route.klasse !== undefined && !/^[a-z][a-z0-9-]*$/.test(route.klasse)) throw new RoutenFehler(`${route.pfad}: Klasse nur a-z 0-9 -`);
    if (route.rate && !(Number.isInteger(route.rate.max) && route.rate.max > 0 && route.rate.fensterSek > 0)) throw new RoutenFehler(`${route.pfad}: rate braucht max > 0 und fensterSek > 0`);
    if (route.webhook && route.methode !== "POST") throw new RoutenFehler(`${route.methode} ${route.pfad}: Webhooks nur mit POST`);
    if (route.roh) {
      if (route.methode !== "POST" && route.methode !== "PUT") throw new RoutenFehler(`${route.methode} ${route.pfad}: roh nur mit POST oder PUT`);
      if (route.body || route.webhook) throw new RoutenFehler(`${route.methode} ${route.pfad}: roh nicht zusammen mit body oder webhook`);
      if (!(Number.isInteger(route.roh.maxBytes) && route.roh.maxBytes > 0)) throw new RoutenFehler(`${route.pfad}: roh.maxBytes muss > 0 sein`);
    }
    if (route.methode === "GET" && route.body) throw new RoutenFehler(`GET ${route.pfad}: GET hat keinen Body`);
    const teile = zerlege(route.pfad);
    const namen = new Set<string>();
    for (const t of teile) {
      if (PARAM.test(t)) {
        if (namen.has(t)) throw new RoutenFehler(`${route.pfad}: Parameter doppelt: ${t}`);
        namen.add(t);
      } else if (!SEGMENT.test(t)) {
        throw new RoutenFehler(`${route.pfad}: Segment nicht erlaubt: ${t} (nur a-z 0-9 . _ - oder :name)`);
      }
    }
    const form = teile.map((t) => (t.startsWith(":") ? ":" : t)).join("/");
    for (const e of this.#eintraege) {
      if (e.route.methode === route.methode && e.teile.map((t) => (t.startsWith(":") ? ":" : t)).join("/") === form) {
        throw new RoutenFehler(`Route doppelt: ${route.methode} ${route.pfad} und ${e.route.pfad}`);
      }
    }
    this.#eintraege.push({ route, teile, params: namen.size });
    // Feste Segmente vor Parametern: /a/neu gewinnt gegen /a/:id.
    this.#eintraege.sort((a, b) => a.params - b.params);
    return this;
  }

  get routen(): readonly Route<any, any>[] {
    return this.#eintraege.map((e) => e.route);
  }

  /** `segmente` sind schon dekodiert. Liefert die Route oder die erlaubten Methoden für 405. */
  finde(methode: string, segmente: readonly string[]): Treffer | { erlaubt: Methode[] } | undefined {
    const erlaubt: Methode[] = [];
    for (const e of this.#eintraege) {
      if (e.teile.length !== segmente.length) continue;
      const params: Record<string, string> = {};
      let passt = true;
      for (let i = 0; i < e.teile.length; i++) {
        const t = e.teile[i]!;
        if (t.startsWith(":")) params[t.slice(1)] = segmente[i]!;
        else if (t !== segmente[i]) { passt = false; break; }
      }
      if (!passt) continue;
      if (e.route.methode === methode) return { route: e.route, params };
      erlaubt.push(e.route.methode);
    }
    return erlaubt.length ? { erlaubt } : undefined;
  }
}
