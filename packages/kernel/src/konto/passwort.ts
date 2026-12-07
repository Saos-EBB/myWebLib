import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { promisify } from "node:util";

/**
 * Passwort-Hash mit scrypt aus node:crypto (Reusable backend/auth/scrypt-passwort-hash-ohne-abhaengigkeit).
 * Format `scrypt$<N>$<salt b64>$<hash b64>`: N steht im String, ein späteres höheres N lässt alte Hashes prüfbar.
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opt: ScryptOptions) => Promise<Buffer>;

const N = 2 ** 15;
/** Obergrenze für N aus der DB: ein manipulierter Eintrag soll den Server nicht mit 1 GB pro Prüfung lahmlegen. */
const MAX_N = 2 ** 16;
export const PASSWORT_MIN = 10;
export const PASSWORT_MAX = 1024;
const KEY = 32;
const MAX_KEY = 64;
const params = (n: number): ScryptOptions => ({ N: n, r: 8, p: 1, maxmem: 256 * n * 8 });

export async function hashePasswort(pw: string): Promise<string> {
  if (pw.length > PASSWORT_MAX) throw new RangeError("Passwort zu lang");
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, KEY, params(N));
  return `scrypt$${N}$${salt.toString("base64")}$${h.toString("base64")}`;
}

/** Kaputtes Format → false, nie eine Ausnahme. */
export async function pruefePasswort(pw: string, gespeichert: string | null | undefined): Promise<boolean> {
  if (!gespeichert || pw.length > PASSWORT_MAX) return false;
  const [algo, nRoh, salt, hash] = gespeichert.split("$");
  const n = Number(nRoh);
  if (algo !== "scrypt" || !salt || !hash) return false;
  if (!Number.isInteger(n) || n < 2 ** 10 || n > MAX_N || (n & (n - 1)) !== 0) return false;
  const soll = Buffer.from(hash, "base64");
  if (soll.length === 0 || soll.length > MAX_KEY) return false;
  const ist = await scrypt(pw, Buffer.from(salt, "base64"), soll.length, params(n));
  return timingSafeEqual(ist, soll);
}

/** Für „User unbekannt“: es wird trotzdem ein Hash gerechnet, sonst verrät die Antwortzeit, ob es die Adresse gibt. */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  return (dummy ??= hashePasswort(randomBytes(16).toString("hex")));
}

/**
 * Pwned Passwords mit k-Anonymität (Reusable passwort-gegen-leaks-pruefen-hibp): nur 5 Zeichen des SHA-1
 * gehen raus. true = geleakt, false = nicht gefunden, null = Dienst nicht erreichbar (fail-open, Aufrufer loggt).
 */
export async function passwortGeleakt(pw: string, basis = "https://api.pwnedpasswords.com", timeoutMs = 2_000): Promise<boolean | null> {
  const sha = createHash("sha1").update(pw).digest("hex").toUpperCase();
  const praefix = sha.slice(0, 5);
  const rest = sha.slice(5);
  try {
    const r = await fetch(`${basis}/range/${praefix}`, { headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    for (const zeile of (await r.text()).split("\n")) {
      const [s, anzahl] = zeile.trim().split(":");
      if (s === rest && Number(anzahl) > 0) return true;
    }
    return false;
  } catch {
    return null;
  }
}
