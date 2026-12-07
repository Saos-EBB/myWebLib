import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/**
 * Schutz öffentlicher Formulare (Handoff k13 Schritt 2): Altcha (Proof-of-Work statt Captcha, keine Daten an Dritte)
 * und ein Rate-Limit im Speicher (ein Prozess pro Mandant, kein Redis).
 * Vorbilder: Reusable altcha-proof-of-work-einmalig, oeffentliches-formular-absichern.
 */

export interface AltchaAufgabe {
  readonly algorithm: "SHA-256";
  readonly challenge: string;
  readonly maxnumber: number;
  readonly salt: string;
  readonly signature: string;
}

export interface AltchaOptionen {
  /** HMAC-Schlüssel, mindestens 32 Zeichen. */
  readonly schluessel: string;
  /** Suchraum: höher = mehr Rechenzeit im Browser. */
  readonly maxZahl?: number;
  readonly gueltigSek?: number;
  readonly jetzt?: () => number;
}

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const gleich = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Format nach Altcha v1 (Kompatibilität mit dem Widget noch nicht geprüft, kommt mit f01/kontakt): challenge = SHA-256(salt + zahl), signature = HMAC-SHA-256(schluessel, challenge),
 * Ablauf steckt signiert im salt (`?expires=`). Lösung kommt als Base64-JSON { algorithm, challenge, number, salt, signature }.
 * Jede Lösung gilt einmal: gemerkt bis zu ihrem Ablauf.
 */
export class Altcha {
  readonly #schluessel: string;
  readonly #maxZahl: number;
  readonly #gueltigSek: number;
  readonly #jetzt: () => number;
  readonly #benutzt = new Map<string, number>();

  constructor(opt: AltchaOptionen) {
    if (opt.schluessel.length < 32) throw new Error("Altcha-Schlüssel braucht mindestens 32 Zeichen");
    this.#schluessel = opt.schluessel;
    this.#maxZahl = opt.maxZahl ?? 100_000;
    this.#gueltigSek = opt.gueltigSek ?? 600;
    this.#jetzt = opt.jetzt ?? Date.now;
  }

  #signatur(challenge: string): string {
    return createHmac("sha256", this.#schluessel).update(challenge).digest("hex");
  }

  aufgabe(): AltchaAufgabe {
    const ablauf = Math.floor(this.#jetzt() / 1000) + this.#gueltigSek;
    const salt = `${randomBytes(12).toString("hex")}?expires=${ablauf}`;
    const challenge = hex(salt + randomInt(this.#maxZahl + 1));
    return { algorithm: "SHA-256", challenge, maxnumber: this.#maxZahl, salt, signature: this.#signatur(challenge) };
  }

  /** true nur bei gültiger, nicht abgelaufener, noch nicht benutzter Lösung. Wirft nie. */
  pruefe(nutzlast: string | undefined): boolean {
    if (!nutzlast || nutzlast.length > 2000) return false;
    let l: { algorithm?: unknown; challenge?: unknown; number?: unknown; salt?: unknown; signature?: unknown };
    try {
      l = JSON.parse(Buffer.from(nutzlast, "base64").toString("utf8"));
    } catch {
      return false;
    }
    if (l === null || typeof l !== "object") return false;
    const { algorithm, challenge, number, salt, signature } = l;
    if (algorithm !== "SHA-256" || typeof challenge !== "string" || typeof salt !== "string" || typeof signature !== "string") return false;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 0 || number > this.#maxZahl) return false;
    const ablauf = Number(/[?&]expires=(\d+)/.exec(salt)?.[1]);
    const jetzt = this.#jetzt();
    if (!Number.isFinite(ablauf) || ablauf * 1000 < jetzt) return false;
    if (!gleich(signature, this.#signatur(challenge)) || !gleich(challenge, hex(salt + number))) return false;
    for (const [s, bis] of this.#benutzt) if (bis < jetzt) this.#benutzt.delete(s);
    if (this.#benutzt.has(signature)) return false;
    this.#benutzt.set(signature, ablauf * 1000);
    return true;
  }
}

export interface Rate {
  readonly max: number;
  readonly fensterSek: number;
}

/** Feste Zeitfenster je Schlüssel. Liefert die Sekunden bis zum nächsten Versuch oder 0 = durch. */
export class Ratenbremse {
  readonly #zaehler = new Map<string, { n: number; bis: number }>();
  constructor(readonly jetzt: () => number = Date.now) {}

  zaehle(schluessel: string, rate: Rate): number {
    const t = this.jetzt();
    if (this.#zaehler.size > 10_000) for (const [k, v] of this.#zaehler) if (v.bis <= t) this.#zaehler.delete(k);
    let z = this.#zaehler.get(schluessel);
    if (!z || z.bis <= t) { z = { n: 0, bis: t + rate.fensterSek * 1000 }; this.#zaehler.set(schluessel, z); }
    z.n++;
    return z.n > rate.max ? Math.ceil((z.bis - t) / 1000) : 0;
  }
}

/**
 * Adresse des Browsers. Hinter Caddy ist der Socket 127.0.0.1/::1; dann gilt der letzte Eintrag in X-Forwarded-For
 * (den hängt Caddy selbst an, frühere Einträge kann der Client fälschen). Ohne Proxy: die Socket-Adresse.
 */
export function clientIp(req: IncomingMessage): string {
  const sock = req.socket.remoteAddress ?? "";
  const lokal = sock === "127.0.0.1" || sock === "::1" || sock === "::ffff:127.0.0.1";
  const xff = req.headers["x-forwarded-for"];
  if (lokal && typeof xff === "string") {
    const letzte = xff.split(",").at(-1)!.trim();
    if (letzte) return letzte;
  }
  return sock;
}
