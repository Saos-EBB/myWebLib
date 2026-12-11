/**
 * Ein Fehlerformat für alle Routen aller Module. Vorbild: Reusable backend/http-server/zentrale-fehlercodes.
 * Antwort immer: { fehler: { code, nachricht, details?, requestId } }.
 */
export const FEHLER = {
  ungueltig: 400,
  altcha: 400,
  signatur: 400,
  json_kaputt: 400,
  nicht_angemeldet: 401,
  verboten: 403,
  fremder_ursprung: 403,
  nicht_gefunden: 404,
  methode_falsch: 405,
  konflikt: 409,
  zu_gross: 413,
  medientyp: 415,
  zu_viele: 429,
  intern: 500,
  ueberlastet: 503,
} as const;

export type FehlerCode = keyof typeof FEHLER;

export class HttpFehler extends Error {
  override name = "HttpFehler";
  constructor(
    readonly code: FehlerCode,
    nachricht?: string,
    readonly details?: unknown,
  ) {
    super(nachricht ?? code);
  }
  get status(): number {
    return FEHLER[this.code];
  }
}

export interface FehlerKoerper {
  fehler: { code: FehlerCode; nachricht: string; details?: unknown; requestId: string };
}

export function fehlerKoerper(f: HttpFehler, requestId: string): FehlerKoerper {
  return { fehler: { code: f.code, nachricht: f.message, ...(f.details === undefined ? {} : { details: f.details }), requestId } };
}
