/**
 * Consent im Browser (Handoff module/web-kit.md, Schritt 2; Entscheidung Kernel-Thread 07.12.):
 * Die Einwilligung gilt im Browser (localStorage, gleicher Schlüssel wie webLab/web-kit/src/consent.ts mit Präfix
 * `mylib-`, damit `askBeforeLoad({ prefix: PRAEFIX, id: zweck, … })` dieselbe Entscheidung sieht).
 * Ist die Person angemeldet, geht jede Entscheidung zusätzlich ins Einwilligungs-Log des Kernels
 * (`POST /api/dsgvo/einwilligungen`, k06). Anonyme Besucher schreiben nichts ins Backend.
 * Herkunft: webLab/web-kit/src/consent.ts (alte Website (privat), Muster der Einwilligungs-Box), hier ohne DOM-Box.
 */

export const PRAEFIX = "mylib-";
const ZWECK = /^[a-z][a-z0-9-]{1,40}$/;

export interface ConsentUmgebung {
  /** Standard: window.localStorage. Gesperrt/fehlt → nichts gemerkt. */
  readonly speicher?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Standard: globales fetch (same-origin, mit Cookie). */
  readonly fetch?: typeof fetch;
  /** Ob eine Sitzung besteht (z. B. aus `GET /api/kernel/ui` → `angemeldet`). */
  readonly angemeldet: boolean;
}

const schluessel = (zweck: string) => `${PRAEFIX}${zweck}-consent`;

function speicherVon(u: ConsentUmgebung) {
  if (u.speicher !== undefined) return u.speicher;
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function lies(zweck: string, u: Pick<ConsentUmgebung, "speicher">): string | null {
  try { return speicherVon(u as ConsentUmgebung)?.getItem(schluessel(zweck)) ?? null; } catch { return null; }
}

/** Nur `"1"` zählt als Einwilligung (kompatibel zu webLab hasConsent). */
export function hatEinwilligung(zweck: string, u: Pick<ConsentUmgebung, "speicher"> = {}): boolean {
  return lies(zweck, u) === "1";
}

/** Ob schon entschieden wurde (Ja `"1"` oder Nein `"0"`); gesperrter Speicher = offen, die Frage kommt wieder. */
export function hatEntschieden(zweck: string, u: Pick<ConsentUmgebung, "speicher"> = {}): boolean {
  const w = lies(zweck, u);
  return w === "1" || w === "0";
}

export type Stand = "ja" | "nein" | "offen";
export function stand(zweck: string, u: Pick<ConsentUmgebung, "speicher"> = {}): Stand {
  const w = lies(zweck, u);
  return w === "1" ? "ja" : w === "0" ? "nein" : "offen";
}

const hoerer = new Set<() => void>();
/** Meldet sich bei Änderungen (eigene Entscheidungen und `storage`-Ereignisse anderer Tabs) an; gibt die Abmeldung zurück. */
export function abonniere(f: () => void): () => void {
  hoerer.add(f);
  const w = globalThis.window;
  w?.addEventListener?.("storage", f);
  return () => { hoerer.delete(f); w?.removeEventListener?.("storage", f); };
}

/**
 * Merkt die Entscheidung im Browser und, wenn angemeldet, im Kernel. `version` = Stand des Hinweistexts.
 * Liefert, ob der Kernel die Entscheidung gespeichert hat (false: anonym oder Fehler; der Browser hat sie trotzdem).
 */
export async function entscheide(zweck: string, version: string, erteilt: boolean, u: ConsentUmgebung): Promise<boolean> {
  if (!ZWECK.test(zweck)) throw new Error(`Zweck '${zweck}' ungültig (a-z 0-9 -)`);
  try {
    const s = speicherVon(u);
    // Ablehnung wird als "0" gemerkt (nicht gelöscht), damit der Banner nicht wiederkommt.
    s?.setItem(schluessel(zweck), erteilt ? "1" : "0");
  } catch {
    // Speicher gesperrt: im Browser ist nichts gemerkt, die Frage kommt wieder.
  }
  for (const f of hoerer) f();
  if (!u.angemeldet) return false;
  try {
    const r = await (u.fetch ?? fetch)("/api/dsgvo/einwilligungen", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ zweck, version, erteilt }),
    });
    return r.ok;
  } catch {
    return false;
  }
}
