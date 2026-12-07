import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

/**
 * TOTP nach RFC 6238 (HMAC-SHA1, 30 s, 6 Stellen) ohne Abhängigkeit, Backup-Codes.
 * Ablauf und Replay-Schutz nach Reusable backend/auth/totp-2fa-mit-backup-codes (dort Python/pyotp).
 */
export const SCHRITT_S = 30;
export const TOLERANZ = 1;
export const BACKUP_ANZAHL = 10;
const BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // ohne 0/o und 1/l/i: wird von Papier abgetippt
const BACKUP_LAENGE = 10;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(buf: Buffer): string {
  let bits = 0, wert = 0, out = "";
  for (const b of buf) {
    wert = (wert << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(wert >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(wert << (5 - bits)) & 31];
  return out;
}

export function base32Lesen(s: string): Buffer {
  const out: number[] = [];
  let bits = 0, wert = 0;
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("kein Base32");
    wert = (wert << 5) | i; bits += 5;
    if (bits >= 8) { out.push((wert >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** 20 Byte = 160 Bit, wie RFC 4226 empfiehlt. */
export function neuesSecret(): string {
  return base32(randomBytes(20));
}

export function totpCode(secret: string, schritt: number, stellen = 6): string {
  const zaehler = Buffer.alloc(8);
  zaehler.writeBigUInt64BE(BigInt(schritt));
  const h = createHmac("sha1", base32Lesen(secret)).update(zaehler).digest();
  const o = h[h.length - 1]! & 0xf;
  const bin = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(bin % 10 ** stellen).padStart(stellen, "0");
}

export const schrittJetzt = (ms = Date.now()) => Math.floor(ms / 1000 / SCHRITT_S);

/** Zeitschritt (±TOLERANZ), zu dem der Code passt, oder null. Den Schritt braucht der Replay-Schutz. */
export function passenderSchritt(secret: string, code: string, ms = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const jetzt = schrittJetzt(ms);
  for (let d = -TOLERANZ; d <= TOLERANZ; d++) if (totpCode(secret, jetzt + d) === code) return jetzt + d;
  return null;
}

export function otpauthUri(secret: string, konto: string, aussteller: string): string {
  const label = encodeURIComponent(`${aussteller}:${konto}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(aussteller)}&algorithm=SHA1&digits=6&period=${SCHRITT_S}`;
}

export function neueBackupCodes(): string[] {
  return Array.from({ length: BACKUP_ANZAHL }, () =>
    Array.from({ length: BACKUP_LAENGE }, () => BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)]).join(""));
}

/** Backup-Codes haben ~49 Bit Zufall; gespeichert wird nur der SHA-256 der normalisierten Eingabe. */
export function backupHash(code: string): string {
  return createHash("sha256").update(code.trim().toLowerCase().replace(/[\s-]/g, "")).digest("hex");
}
