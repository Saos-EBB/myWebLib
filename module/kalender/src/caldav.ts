/**
 * CalDAV-Schreibzugriff (App → Server) für das Modul kalender, mit `fetch` (kein Paket).
 * Spec nennt tsdav; das zieht über xml-js das Paket `sax` 1.6.2 mit, dessen Lizenz BlueOak-1.0.0 nicht auf der
 * Liste steht (AGENTS.md Regel 7). Gebraucht wird nur PUT und DELETE (RFC 4791 5.3.2) mit Basic Auth, ohne
 * Verzeichnis-Abruf (PROPFIND): die Adresse der Kalender-Sammlung steht in der Config, jeder Termin ist `<id>.ics`.
 */

export interface CaldavZugang {
  /** Adresse der Kalender-Sammlung, mit Schrägstrich am Ende. */
  readonly url: string;
  readonly benutzer: string;
  readonly passwort: string;
}

/** Statuscode einer Antwort; 0 = keine Antwort (Netz, Zeitüberschreitung). */
export interface CaldavErgebnis {
  readonly status: number;
}

const TIMEOUT_MS = 15_000;

function adresse(z: CaldavZugang, objekt: string): string {
  return new URL(encodeURIComponent(objekt), z.url.endsWith("/") ? z.url : `${z.url}/`).href;
}

async function senden(z: CaldavZugang, methode: "PUT" | "DELETE", objekt: string, body?: string): Promise<CaldavErgebnis> {
  try {
    const r = await fetch(adresse(z, objekt), {
      method: methode,
      headers: {
        Authorization: `Basic ${Buffer.from(`${z.benutzer}:${z.passwort}`).toString("base64")}`,
        ...(body === undefined ? {} : { "Content-Type": "text/calendar; charset=utf-8" }),
      },
      body,
      // Keine Weiterleitung: sie würde die Zugangsdaten an einen anderen Ort schicken.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: r.status };
  } catch {
    return { status: 0 };
  }
}

/** Legt `<objekt>` an oder ersetzt es (PUT ist idempotent). */
export const caldavPut = (z: CaldavZugang, objekt: string, ics: string): Promise<CaldavErgebnis> => senden(z, "PUT", objekt, ics);

/** Löscht `<objekt>`; 404 heißt: ist schon weg. */
export const caldavDelete = (z: CaldavZugang, objekt: string): Promise<CaldavErgebnis> => senden(z, "DELETE", objekt);

export const erfolgreich = (status: number): boolean => status >= 200 && status < 300;
