import { z } from "zod";
import type { Pool } from "pg";
import type { Route } from "./http/router";

/**
 * Admin-Ansicht des Audit-Logs (Handoff k07 Schritt 2): GET /api/kernel/audit, Recht kernel.admin, liest als
 * mylib_kernel (nur SELECT). Filter sind alle optional und werden UND-verknüpft; Blättern rückwärts per `vor` (id).
 */
export const AuditFilter = z.object({
  /** Modulname wie im Manifest (mail-eingang) oder als Rolle (mail_eingang). */
  modul: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/).transform((m) => m.replace(/-/g, "_")).optional(),
  aktion: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).optional(),
  akteur: z.uuid().optional(),
  ziel: z.string().max(200).optional(),
  von: z.iso.datetime({ offset: true }).optional(),
  bis: z.iso.datetime({ offset: true }).optional(),
  vor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
export type AuditFilter = z.infer<typeof AuditFilter>;

export interface AuditZeile {
  readonly id: number;
  readonly zeit: string;
  readonly modul: string;
  readonly akteur: string | null;
  readonly aktion: string;
  readonly ziel: string | null;
  readonly grund: string | null;
  readonly details: Record<string, unknown>;
}

export interface AuditSeite {
  readonly eintraege: AuditZeile[];
  /** id für `vor`, wenn es ältere Einträge gibt. */
  readonly weiter: number | null;
}

export async function leseAudit(pool: Pool, f: AuditFilter): Promise<AuditSeite> {
  const bed: string[] = [];
  const werte: unknown[] = [];
  const und = (spalte: string, op: string, wert: unknown) => { werte.push(wert); bed.push(`${spalte} ${op} $${werte.length}`); };
  if (f.modul) und("modul", "=", f.modul);
  if (f.aktion) und("aktion", "=", f.aktion);
  if (f.akteur) und("akteur", "=", f.akteur);
  if (f.ziel) und("ziel", "=", f.ziel);
  if (f.von) und("zeit", ">=", f.von);
  if (f.bis) und("zeit", "<", f.bis);
  if (f.vor) und("id", "<", f.vor);
  werte.push(f.limit + 1);
  const wo = bed.length ? `WHERE ${bed.join(" AND ")}` : "";
  const r = await pool.query(
    `SELECT id::int AS id, zeit, modul, akteur, aktion, ziel, grund, details FROM kernel.audit ${wo} ORDER BY id DESC LIMIT $${werte.length}`, werte);
  const eintraege = r.rows.slice(0, f.limit).map((z) => ({ ...z, zeit: (z.zeit as Date).toISOString() })) as AuditZeile[];
  return { eintraege, weiter: r.rows.length > f.limit ? eintraege[eintraege.length - 1]!.id : null };
}

export function auditRoute(pool: Pool): Route<any, any> {
  return { methode: "GET", pfad: "/api/kernel/audit", recht: "kernel.admin", query: AuditFilter, handler: ({ query }) => leseAudit(pool, query) };
}
