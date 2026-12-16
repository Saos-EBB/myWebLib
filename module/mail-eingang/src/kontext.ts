import { HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { MailEingangConfig } from "./config";

export type Ctx = ModulKontext<MailEingangConfig>;
export const MAX_TEXT = 20_000;

export function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "mail-eingang läuft ohne DB");
  return ctx.db;
}

/** Postgres-Text darf kein NUL enthalten; Länge wie in den CHECKs der Tabellen. */
export const bereinige = (s: string, max: number): string => s.replaceAll("\u0000", "").slice(0, max);
