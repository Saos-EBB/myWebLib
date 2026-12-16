import type { Api } from "./api.js";

/**
 * Altcha-Löser für öffentliche Formulare (u01 Schritt 5): holt `GET /api/kernel/altcha`, sucht die Zahl mit
 * SHA-256(salt + zahl) = challenge per WebCrypto (in Stücken, der Browser bleibt bedienbar) und gibt die Nutzlast für den
 * Header `X-Altcha` zurück (Base64 von { algorithm, challenge, number, salt, signature }). Format: packages/kernel/src/http/formularschutz.ts.
 * Eigener Code, keine Abhängigkeit, nichts geht an Dritte.
 */

export interface AltchaAufgabe {
  readonly algorithm: "SHA-256";
  readonly challenge: string;
  readonly maxnumber: number;
  readonly salt: string;
  readonly signature: string;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = new TextEncoder();
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

export class AltchaFehler extends Error {
  override name = "AltchaFehler";
}

/** Sucht die Zahl; `stueck` Hashes laufen parallel, dann kommt eine Pause für die Oberfläche. */
export async function loeseAufgabe(a: AltchaAufgabe, opt: { stueck?: number; signal?: AbortSignal } = {}): Promise<string> {
  if (a.algorithm !== "SHA-256" || !Number.isInteger(a.maxnumber) || a.maxnumber < 0 || a.maxnumber > 10_000_000) throw new AltchaFehler("Aufgabe nicht lösbar");
  const stueck = opt.stueck ?? 500;
  for (let start = 0; start <= a.maxnumber; start += stueck) {
    if (opt.signal?.aborted) throw new AltchaFehler("abgebrochen");
    const ende = Math.min(start + stueck - 1, a.maxnumber);
    const zahlen = Array.from({ length: ende - start + 1 }, (_, i) => start + i);
    const hashes = await Promise.all(zahlen.map(async (n) => hex(await crypto.subtle.digest("SHA-256", bytes.encode(a.salt + n)))));
    const i = hashes.indexOf(a.challenge);
    if (i >= 0) {
      const json = JSON.stringify({ algorithm: a.algorithm, challenge: a.challenge, number: zahlen[i], salt: a.salt, signature: a.signature });
      return btoa(String.fromCharCode(...bytes.encode(json)));
    }
    await pause();
  }
  throw new AltchaFehler("Keine Lösung gefunden");
}

/** Aufgabe holen und lösen. `abruf` nur für Tests. */
export async function holeAltcha(opt: { abruf?: typeof fetch; signal?: AbortSignal } = {}): Promise<string> {
  const f = opt.abruf ?? globalThis.fetch.bind(globalThis);
  let r: Response;
  try {
    r = await f("/api/kernel/altcha", { headers: { Accept: "application/json" }, credentials: "same-origin", ...(opt.signal ? { signal: opt.signal } : {}) });
  } catch {
    throw new AltchaFehler("Prüfung nicht erreichbar");
  }
  if (!r.ok) throw new AltchaFehler("Prüfung nicht verfügbar");
  const a = (await r.json().catch(() => null)) as AltchaAufgabe | null;
  if (!a || typeof a.challenge !== "string" || typeof a.salt !== "string" || typeof a.signature !== "string") throw new AltchaFehler("Prüfung unlesbar");
  return loeseAufgabe(a, opt.signal ? { signal: opt.signal } : {});
}

/** Gleiche Aufgabe wie `AltchaAufgabe` (Name aus U-s4). */
export type AltchaAufgabeDaten = AltchaAufgabe;

/** Aufgabe über eine `Api` holen und lösen (U-s4, Support-Seiten): Wert für den Header `X-Altcha`. */
export async function altchaNutzlast(api: Api, signal?: AbortSignal): Promise<string> {
  const aufgabe = await api<AltchaAufgabe>("/api/kernel/altcha", { signal });
  try {
    return await loeseAufgabe(aufgabe, signal ? { signal } : {});
  } catch {
    throw new AltchaFehler("Prüfung konnte nicht gelöst werden");
  }
}
