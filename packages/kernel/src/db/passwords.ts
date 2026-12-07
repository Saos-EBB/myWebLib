import { createHmac } from "node:crypto";

export const PASSWORD_FORMAT = /^[0-9a-f]{64}$/;
export const MIN_SECRET_LENGTH = 32;

/**
 * Passwort einer Modul-Rolle: HMAC-SHA256 über "mylib-db-module:<rolle>", Schlüssel ist KERNEL_DB_MODULE_SECRET,
 * als Hex. Hex, weil es in ALTER ROLE als Literal steht (dort gibt es keine Bind-Parameter).
 * Vorbild: yb-java ModulePasswords.java. Taucht nie in Logs oder Meldungen auf.
 */
export function modulePassword(secret: string, role: string): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`KERNEL_DB_MODULE_SECRET muss mindestens ${MIN_SECRET_LENGTH} Zeichen haben`);
  return createHmac("sha256", secret).update(`mylib-db-module:${role}`, "utf8").digest("hex");
}
