/**
 * fetch-Wrapper für die Kernel-API: Cookie, JSON, Fehlercodes aus packages/kernel/src/http/fehler.ts.
 * CSRF: der Kernel prüft `Sec-Fetch-Site`/`Origin` (k01), der Browser setzt beides selbst. Deshalb
 * gibt es kein Token, aber Anfragen gehen nur an denselben Origin (`credentials: "same-origin"`).
 */

/** Codes des Kernels plus `netz` (keine Antwort) und `antwort_kaputt` (kein Fehler-JSON). */
export type ApiFehlerCode =
  | "ungueltig" | "json_kaputt" | "nicht_angemeldet" | "verboten" | "fremder_ursprung" | "nicht_gefunden"
  | "methode_falsch" | "konflikt" | "zu_gross" | "medientyp" | "intern" | "ueberlastet" | "netz" | "antwort_kaputt";

export class ApiFehler extends Error {
  override name = "ApiFehler";
  constructor(
    readonly code: ApiFehlerCode,
    readonly status: number,
    nachricht: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(nachricht);
  }
}

export interface ApiOptionen {
  readonly fetch?: typeof fetch;
  /** Bei 401: z. B. Zugang im Router auf Gast setzen. */
  readonly beiNichtAngemeldet?: () => void;
}

export interface Anfrage {
  readonly methode?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: unknown;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly signal?: AbortSignal;
  /** Zusätzliche Header, z. B. `Idempotency-Key`. `Accept` und `Content-Type` setzt der Wrapper. */
  readonly headers?: Readonly<Record<string, string>>;
}

export type Api = <T = unknown>(pfad: string, anfrage?: Anfrage) => Promise<T>;

let standardApi: Api | undefined;

/**
 * Ohne Optionen immer dieselbe Funktion: Seiten der Module schreiben `api = erstelleApi()` als Standardwert und nehmen `api`
 * in die Abhängigkeiten ihrer Effekte. Eine neue Funktion je Rendern ließe jeden Effekt endlos neu laden.
 */
export function erstelleApi(opt: ApiOptionen = {}): Api {
  if (Object.keys(opt).length === 0) return (standardApi ??= baueApi(opt));
  return baueApi(opt);
}

function baueApi(opt: ApiOptionen): Api {
  const f = opt.fetch ?? globalThis.fetch.bind(globalThis);
  return async <T,>(pfad: string, a: Anfrage = {}): Promise<T> => {
    if (!pfad.startsWith("/api/")) throw new Error(`api: Pfad '${pfad}' liegt nicht unter /api/`);
    let url = pfad;
    if (a.query) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(a.query)) if (v !== undefined) q.set(k, String(v));
      const s = q.toString();
      if (s) url += `?${s}`;
    }
    const headers: Record<string, string> = { ...a.headers, Accept: "application/json" };
    if (a.body !== undefined) headers["Content-Type"] = "application/json";
    let r: Response;
    try {
      r = await f(url, {
        method: a.methode ?? (a.body === undefined ? "GET" : "POST"),
        headers,
        body: a.body === undefined ? undefined : JSON.stringify(a.body),
        credentials: "same-origin",
        signal: a.signal,
      });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new ApiFehler("netz", 0, "Keine Verbindung zum Server");
    }
    if (r.status === 204) return undefined as T;
    const text = await r.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (r.ok) {
      if (json === undefined && text) throw new ApiFehler("antwort_kaputt", r.status, "Antwort ist kein JSON");
      return json as T;
    }
    if (r.status === 401) opt.beiNichtAngemeldet?.();
    const fe = (json as { fehler?: { code?: string; nachricht?: string; details?: unknown; requestId?: string } } | undefined)?.fehler;
    if (fe && typeof fe.code === "string") {
      throw new ApiFehler(fe.code as ApiFehlerCode, r.status, fe.nachricht ?? fe.code, fe.details, fe.requestId);
    }
    throw new ApiFehler("antwort_kaputt", r.status, `HTTP ${r.status}`);
  };
}

/** Antwort von `GET /api/kernel/ui` (packages/kernel/src/ui.ts). */
export interface UiDaten {
  readonly module: readonly { name: string; seiten: boolean; admin: boolean; bloecke: boolean; layouts: boolean }[];
  readonly navigation: readonly { modul: string; label: string; pfad: string; recht?: string }[];
  readonly angemeldet: boolean;
  readonly rechte: readonly string[];
  /** Layout aus tenant.json, `<modul>.<name>`. */
  readonly layout?: string;
  /** Offene Registrierung (konto.registrierung). */
  readonly registrierung?: boolean;
}

export const ladeUi = (api: Api, signal?: AbortSignal) => api<UiDaten>("/api/kernel/ui", { signal });
