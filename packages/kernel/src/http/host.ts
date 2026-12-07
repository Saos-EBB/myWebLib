import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Altcha, clientIp, Ratenbremse } from "./formularschutz";
import { lastmesser, type Lastschutz, STANDARD_LASTSCHUTZ } from "./lastschutz";
import { ZodError } from "zod";
import { HttpFehler, fehlerKoerper } from "./fehler";
import type { Route, Router } from "./router";

/** Wer angemeldet ist. Kommt mit k05 (Konto) aus der Session, bis dahin von außen. */
export interface Nutzer {
  readonly id: string;
  readonly rechte: ReadonlySet<string>;
}

export interface Anfrage<Q = unknown, B = unknown> {
  readonly requestId: string;
  readonly nutzer: Nutzer | null;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Q;
  readonly body: B;
  readonly req: IncomingMessage;
  readonly log: Log;
}

/** Eine Antwort mit eigenem Status/Headern. Sonst: Rückgabewert = 200 JSON, undefined = 204. */
export class Antwort {
  constructor(
    readonly status: number,
    readonly body?: unknown,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {}
}

/**
 * Lang laufende Antwort (SSE, k08): der Handler schreibt selbst auf `res`. `signal` feuert beim Stoppen des Hosts,
 * dann muss `lauf` die Antwort beenden. Sicherheits-Header und X-Request-Id sind schon gesetzt.
 */
export class Strom {
  constructor(readonly lauf: (res: ServerResponse, signal: AbortSignal) => Promise<void>) {}
}

export type Log = (stufe: "info" | "warn" | "error", nachricht: string, daten?: Record<string, unknown>) => void;

export const jsonLog: Log = (stufe, nachricht, daten) => {
  const zeile = JSON.stringify({ zeit: new Date().toISOString(), stufe, nachricht, ...daten });
  (stufe === "info" ? process.stdout : process.stderr).write(zeile + "\n");
};

export interface HostOptionen {
  readonly router: Router;
  /** Liest die Session. null = nicht angemeldet. */
  readonly authentifiziere?: (req: IncomingMessage) => Promise<Nutzer | null>;
  /** Origins, von denen schreibende Browser-Anfragen kommen dürfen, z. B. https://halde.at. */
  readonly erlaubteOrigins?: readonly string[];
  readonly log?: Log;
  readonly limits?: Partial<Limits>;
  /** k13: Schotten je Routenklasse und Lastabwurf bei blockierter Event-Loop. */
  readonly lastschutz?: Partial<Lastschutz>;
  /** k13: Pflicht, sobald eine Route `altcha` hat. */
  readonly altcha?: Altcha;
}

export interface Limits {
  readonly bodyBytes: number;
  readonly headerBytes: number;
  /** Ganze Anfrage inkl. Body. */
  readonly requestMs: number;
  readonly headersMs: number;
  /** Länger als der Leerlauf von Caddy, damit immer Caddy die Verbindung schließt (Reusable graceful-shutdown-keepalive). */
  readonly keepAliveMs: number;
  /** Notbremse beim Stoppen. */
  readonly stoppMs: number;
}

export const STANDARD_LIMITS: Limits = {
  bodyBytes: 1_000_000,
  headerBytes: 16_384,
  requestMs: 30_000,
  headersMs: 66_000,
  keepAliveMs: 65_000,
  stoppMs: 8_000,
};

const SICHERHEITS_HEADER: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
};

const SCHREIBEND = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface Host {
  readonly server: Server;
  /** Lauscht nur intern; TLS und HTTP/2 macht Caddy (Chat Nachr. 23 Regel 1). */
  starten(port: number, host?: string): Promise<AddressInfo>;
  /** Keine neuen Verbindungen, laufende Anfragen werden fertig, danach `beiStopp` der Reihe nach. */
  stoppen(): Promise<void>;
  beiStopp(fn: () => void | Promise<void>): void;
}

function sende(res: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
  if (res.headersSent) { res.destroy(); return; }
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (body === undefined || status === 204 || status === 304) { res.writeHead(status).end(); return; }
  // Rohe Bytes (CSS, Dateien): Content-Type kommt aus den Headern der Antwort.
  if (Buffer.isBuffer(body)) { res.writeHead(status).end(body); return; }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.writeHead(status).end(JSON.stringify(body));
}

function segmente(pfad: string): string[] {
  if (pfad === "/") return [];
  const roh = pfad.slice(1).split("/");
  try {
    return roh.map((s) => decodeURIComponent(s));
  } catch {
    throw new HttpFehler("ungueltig", "Pfad ist nicht gültig kodiert");
  }
}

function queryObjekt(sp: URLSearchParams): Record<string, string | string[]> {
  const q: Record<string, string | string[]> = Object.create(null);
  for (const [k, v] of sp) {
    const alt = q[k];
    q[k] = alt === undefined ? v : Array.isArray(alt) ? [...alt, v] : [alt, v];
  }
  return { ...q };
}

/** Schreibende Browser-Anfragen nur vom eigenen Origin (Reusable formular-csrf-trotz-samesite). Ohne beide Header ist es kein Browser. */
function pruefeUrsprung(req: IncomingMessage, erlaubt: readonly string[]): void {
  const site = req.headers["sec-fetch-site"];
  if (typeof site === "string") {
    if (site !== "same-origin" && site !== "none") throw new HttpFehler("fremder_ursprung", "Anfrage von fremder Seite");
    return;
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && !erlaubt.includes(origin)) throw new HttpFehler("fremder_ursprung", "Anfrage von fremder Seite");
}

async function leseBytes(req: IncomingMessage, max: number): Promise<Buffer[]> {
  const laenge = Number(req.headers["content-length"] ?? "NaN");
  if (Number.isFinite(laenge) && laenge > max) throw new HttpFehler("zu_gross", `Body größer als ${max} Bytes`);
  const teile: Buffer[] = [];
  let groesse = 0;
  for await (const stueck of req) {
    groesse += (stueck as Buffer).length;
    if (groesse > max) throw new HttpFehler("zu_gross", `Body größer als ${max} Bytes`);
    teile.push(stueck as Buffer);
  }
  return teile;
}

/** Route mit `roh`: Bytes ungeparst, Content-Type gegen `typen` (ohne Parameter wie `; charset`). */
async function leseRoh(req: IncomingMessage, roh: NonNullable<Route["roh"]>): Promise<Buffer> {
  const typ = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (roh.typen && !roh.typen.includes(typ)) throw new HttpFehler("medientyp", `Erlaubt: ${roh.typen.join(", ")}`);
  const b = Buffer.concat(await leseBytes(req, roh.maxBytes));
  if (b.length === 0) throw new HttpFehler("ungueltig", "Body fehlt");
  return b;
}

async function leseBody(req: IncomingMessage, max: number, pruefe?: (roh: Buffer, req: IncomingMessage) => void | Promise<void>): Promise<unknown> {
  const typ = req.headers["content-type"] ?? "";
  const teile = await leseBytes(req, max);
  const groesse = teile.reduce((n, t) => n + t.length, 0);
  if (pruefe) {
    // Webhook (k13): Signatur über die rohen Bytes, bevor irgendetwas geparst wird.
    try {
      await pruefe(Buffer.concat(teile), req);
    } catch (e) {
      throw e instanceof HttpFehler ? e : new HttpFehler("signatur", "Signatur ungültig");
    }
  }
  if (groesse === 0) return undefined;
  if (!/^application\/json(\s*;|$)/i.test(typ)) throw new HttpFehler("medientyp", "Nur application/json");
  try {
    return JSON.parse(Buffer.concat(teile).toString("utf8"));
  } catch {
    throw new HttpFehler("json_kaputt", "Body ist kein gültiges JSON");
  }
}

function zodDetails(e: ZodError): { pfad: string; nachricht: string }[] {
  return e.issues.map((i) => ({ pfad: i.path.join("."), nachricht: i.message }));
}

export function erstelleHost(opt: HostOptionen): Host {
  const limits: Limits = { ...STANDARD_LIMITS, ...opt.limits };
  const log = opt.log ?? jsonLog;
  const erlaubt = opt.erlaubteOrigins ?? [];
  const stoppHooks: (() => void | Promise<void>)[] = [];
  const offen = new Set<ServerResponse>();
  let stoppt = false;
  const stopp = new AbortController();
  const schutz: Lastschutz = { ...STANDARD_LASTSCHUTZ, ...opt.lastschutz, schotten: { ...STANDARD_LASTSCHUTZ.schotten, ...opt.lastschutz?.schotten } };
  for (const r of opt.router.routen) {
    if (r.klasse !== undefined && schutz.schotten[r.klasse] === undefined) throw new Error(`${r.methode} ${r.pfad}: Klasse '${r.klasse}' hat kein Schott (lastschutz.schotten)`);
  }
  for (const r of opt.router.routen) {
    if (r.altcha && !opt.altcha) throw new Error(`${r.methode} ${r.pfad}: Route verlangt Altcha, aber der Host hat keins`);
  }
  const bremse = new Ratenbremse();
  const belegt = new Map<string, number>();
  const messer = lastmesser(schutz.messIntervallMs);

  async function bearbeite(req: IncomingMessage, res: ServerResponse, requestId: string): Promise<void> {
    // req.url ist nur Pfad + Query. Kein req.headersDistinct (Chat Nachr. 23: __proto__-Absturz März 2026).
    const url = new URL(req.url ?? "/", "http://intern");
    const treffer = opt.router.finde(req.method ?? "", segmente(url.pathname));
    if (!treffer) throw new HttpFehler("nicht_gefunden", "Route gibt es nicht");
    if ("erlaubt" in treffer) {
      res.setHeader("Allow", treffer.erlaubt.join(", "));
      throw new HttpFehler("methode_falsch", "Methode nicht erlaubt");
    }
    const { route, params } = treffer;
    // Lastabwurf vor allem anderen (Auth, Body): schnell 503 statt langsam Timeout (Reusable lastabwurf-503).
    const klasse = schutz.schotten[route.klasse ?? "standard"] === undefined ? "standard" : (route.klasse ?? "standard");
    const n = belegt.get(klasse) ?? 0;
    if (messer.lagMs() > schutz.maxLagMs || n >= schutz.schotten[klasse]!) {
      res.setHeader("Retry-After", "1");
      throw new HttpFehler("ueberlastet", "Gerade überlastet, bitte gleich nochmal");
    }
    belegt.set(klasse, n + 1);
    try {
      await bearbeiteRoute(req, res, requestId, route, params, url);
    } finally {
      belegt.set(klasse, belegt.get(klasse)! - 1);
    }
  }

  async function bearbeiteRoute(req: IncomingMessage, res: ServerResponse, requestId: string, route: Route<any, any>, params: Readonly<Record<string, string>>, url: URL): Promise<void> {
    if (route.rate) {
      const warten = bremse.zaehle(`${route.methode} ${route.pfad} ${clientIp(req)}`, route.rate);
      if (warten) {
        res.setHeader("Retry-After", String(warten));
        throw new HttpFehler("zu_viele", "Zu viele Anfragen, bitte später nochmal");
      }
    }
    if (SCHREIBEND.has(route.methode)) pruefeUrsprung(req, erlaubt);
    if (route.altcha) {
      const l = req.headers["x-altcha"];
      if (!opt.altcha!.pruefe(typeof l === "string" ? l : undefined)) throw new HttpFehler("altcha", "Prüfung fehlt oder ist ungültig");
    }

    let nutzer: Nutzer | null = null;
    if (!route.oeffentlich || opt.authentifiziere) nutzer = (await opt.authentifiziere?.(req)) ?? null;
    if (!route.oeffentlich) {
      if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
      if (!nutzer.rechte.has(route.recht!)) throw new HttpFehler("verboten", `Recht fehlt: ${route.recht}`);
    }

    const query = route.query ? route.query.parse(queryObjekt(url.searchParams)) : undefined;
    let body: unknown;
    if (route.roh) {
      body = await leseRoh(req, route.roh);
    } else {
      const roh = await leseBody(req, limits.bodyBytes, route.webhook);
      if (roh !== undefined && !route.body) throw new HttpFehler("ungueltig", "Diese Route nimmt keinen Body");
      body = route.body ? route.body.parse(roh) : undefined;
    }

    const ergebnis = await route.handler({ requestId, nutzer, params, query, body, req, log });
    if (ergebnis instanceof Strom) await ergebnis.lauf(res, stopp.signal);
    else if (ergebnis instanceof Antwort) sende(res, ergebnis.status, ergebnis.body, ergebnis.headers);
    else if (ergebnis === undefined) sende(res, 204, undefined);
    else sende(res, 200, ergebnis);
  }

  const server = createServer({ maxHeaderSize: limits.headerBytes }, (req, res) => {
    const requestId = randomUUID();
    offen.add(res);
    res.on("close", () => offen.delete(res));
    res.setHeader("X-Request-Id", requestId);
    for (const [k, v] of Object.entries(SICHERHEITS_HEADER)) res.setHeader(k, v);
    if (stoppt) res.setHeader("Connection", "close");

    bearbeite(req, res, requestId).catch((e: unknown) => {
      let f: HttpFehler;
      if (e instanceof HttpFehler) f = e;
      else if (e instanceof ZodError) f = new HttpFehler("ungueltig", "Eingabe ungültig", zodDetails(e));
      else {
        log("error", "Fehler in Route", { requestId, methode: req.method, pfad: req.url, fehler: e instanceof Error ? e.stack : String(e) });
        f = new HttpFehler("intern", "Interner Fehler");
      }
      // Nach 413 den Rest nicht mehr lesen: Verbindung nach der Antwort schließen.
      if (f.code === "zu_gross" || f.code === "ueberlastet") res.setHeader("Connection", "close");
      sende(res, f.status, fehlerKoerper(f, requestId));
    });
  });
  server.requestTimeout = limits.requestMs;
  server.headersTimeout = limits.headersMs;
  server.keepAliveTimeout = limits.keepAliveMs;

  return {
    server,
    starten(port, host = "127.0.0.1") {
      return new Promise((ok, fehler) => {
        server.once("error", fehler);
        server.listen(port, host, () => {
          server.off("error", fehler);
          ok(server.address() as AddressInfo);
        });
      });
    },
    beiStopp(fn) {
      stoppHooks.push(fn);
    },
    async stoppen() {
      if (stoppt) return;
      stoppt = true;
      stopp.abort();
      for (const res of offen) if (!res.headersSent) res.setHeader("Connection", "close");
      await new Promise<void>((ok) => {
        const notbremse = setTimeout(() => { server.closeAllConnections(); }, limits.stoppMs);
        notbremse.unref();
        server.close(() => { clearTimeout(notbremse); ok(); });
        server.closeIdleConnections();
      });
      messer.stoppen();
      for (const fn of stoppHooks) await fn();
    },
  };
}
