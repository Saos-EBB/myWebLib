import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Bestell-Link: `<id>.<ablaufTag>.<HMAC-SHA-256>` (Handoff module/bestellung, Abschnitt Bestell-Link).
 * `ablaufTag` = Tage seit 1970 (UTC), bis einschließlich diesem Tag gültig. Signiert, läuft ab, deterministisch:
 * gleiche Bestellung und gleiche Config liefern denselben Link, ohne dass ein Token in der DB steht.
 * Herkunft: Idee aus skeletons/s3-shop `shop-order-token.ts` (HMAC-Link), hier mit Ablauf und ohne Klartext in der DB.
 */

const TAG_MS = 86_400_000;
export const SCHLUESSEL_MIN = 32;
const FORM = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{1,7})\.([A-Za-z0-9_-]{43})$/;
/** Gleiche Form wie `FORM`, für die Eingabeprüfung der Routen. */
export const TOKEN_MUSTER = FORM;

export const tagVon = (d: Date): number => Math.floor(d.getTime() / TAG_MS);

const mac = (schluessel: string, id: string, tag: number): string =>
  createHmac("sha256", schluessel).update(`bestellung:${id}:${tag}`).digest("base64url");

/** Baut das Token. `ablaufTag` ist der letzte gültige Tag. */
export function baueToken(schluessel: string, id: string, ablaufTag: number): string {
  if (schluessel.length < SCHLUESSEL_MIN) throw new Error("BESTELLUNG_LINK_SCHLUESSEL ist zu kurz");
  return `${id}.${ablaufTag}.${mac(schluessel, id, ablaufTag)}`;
}

/** Der Link einer Bestellung: Ablauf = Erstelltag + `linkTage`. */
export const tokenFuer = (schluessel: string, id: string, erstellt: Date, linkTage: number): string => baueToken(schluessel, id, tagVon(erstellt) + linkTage);

/** Die Bestell-ID, wenn Form, Signatur und Ablauf stimmen, sonst null (Aufrufer antwortet überall gleich mit 404). */
export function pruefeToken(schluessel: string, token: string, jetzt: Date = new Date()): string | null {
  const m = FORM.exec(token);
  if (!m || schluessel.length < SCHLUESSEL_MIN) return null;
  const [, id, tagText, signatur] = m as unknown as [string, string, string, string];
  const tag = Number(tagText);
  const soll = Buffer.from(mac(schluessel, id, tag));
  const ist = Buffer.from(signatur);
  if (soll.length !== ist.length || !timingSafeEqual(soll, ist)) return null;
  return tag >= tagVon(jetzt) ? id : null;
}
