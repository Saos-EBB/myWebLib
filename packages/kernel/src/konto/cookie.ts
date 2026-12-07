import { createHash, randomBytes } from "node:crypto";

/**
 * Session-Cookie: httpOnly, SameSite=Lax, Secure (Reusable backend/auth/httponly-session-cookie), aber
 * kein JWT: im Cookie steht ein Zufallstoken, die DB kennt nur seinen Hash. Abmelden und Sperren wirken sofort.
 */
export const COOKIE = "mylib_sitzung";

export function neuerToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: tokenHash(token) };
}

export function tokenHash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** Secure ist Standard. Nur `cookieUnsicher` (lokal über http) lässt es weg. */
export function cookieSetzen(token: string, maxAgeS: number, unsicher: boolean): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${unsicher ? "" : "; Secure"}`;
}

/** Gleiche Attribute wie beim Setzen, sonst legt der Browser ein zweites Cookie an. */
export function cookieLoeschen(unsicher: boolean): string {
  return cookieSetzen("", 0, unsicher);
}

/** Name exakt vergleichen (nicht `xmylib_sitzung`), am ersten `=` trennen, nur base64url-Werte. */
export function leseCookie(header: string | undefined): string | null {
  if (!header) return null;
  for (const teil of header.split(";")) {
    const i = teil.indexOf("=");
    if (i > 0 && teil.slice(0, i).trim() === COOKIE) {
      const wert = teil.slice(i + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(wert) ? wert : null;
    }
  }
  return null;
}
