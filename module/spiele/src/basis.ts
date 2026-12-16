import type { PoolClient } from "pg";
import { z } from "zod";
import { HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { SpieleConfig } from "./config";
import type { Status } from "./zustand";

/** Gemeinsame Typen und Helfer von `spiele`. */

export type Ctx = ModulKontext<SpieleConfig>;

export function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("spiele braucht eine Datenbank");
  return ctx.db;
}

/** Config mit den Laufzeit-Einstellungen des Owners (einsatz, wetten, kommentarBonus, aufteilung). */
export const cfg = (ctx: Ctx): Promise<SpieleConfig> => ctx.einstellungen.lesen();

/** Teil des Moduls (`aktiv`): ausgeschaltet = 404, als gäbe es die Route nicht. */
export async function teil(ctx: Ctx, name: SpieleConfig["aktiv"][number]): Promise<SpieleConfig> {
  const c = await cfg(ctx);
  if (!c.aktiv.includes(name)) throw new HttpFehler("nicht_gefunden", "Nicht gefunden");
  return c;
}

export interface BeefZeile {
  id: string;
  initiator_id: string;
  ziel_id: string;
  tldr: string;
  status: Status;
  sieger_id: string | null;
  dauer_sek: number;
  endet: Date | null;
  einsatz: number;
  pot: number;
  initiator_zahlte: boolean;
  ziel_zahlte: boolean;
  annahme_laeuft: boolean;
  spielart: "rps" | "tictactoe" | "mastermind" | "reaction";
  antwort_bis: Date | null;
  spiel_frist: Date | null;
  kommentar_bis: Date | null;
  erstellt: Date;
}

export const istUuid = (s: unknown): s is string => z.uuid().safeParse(s).success;

/** Beef sperren (`FOR UPDATE`). Jede Zustandsänderung läuft unter dieser Sperre, danach sind Spielstand und Geld sicher. */
export async function sperre(c: PoolClient, id: string): Promise<BeefZeile | null> {
  if (!istUuid(id)) return null;
  return (await c.query<BeefZeile>("SELECT * FROM beefs WHERE id = $1 FOR UPDATE", [id])).rows[0] ?? null;
}

export const seiteVon = (b: Pick<BeefZeile, "initiator_id" | "ziel_id">, userId: string): "initiator" | "ziel" | null =>
  b.initiator_id === userId ? "initiator" : b.ziel_id === userId ? "ziel" : null;

/** Sagt den Beteiligten per SSE, dass sich am Beef etwas geändert hat. Die Daten holt der Client per GET (mit Schwärzung). */
export function meldeBrett(ctx: Ctx, b: Pick<BeefZeile, "id" | "initiator_id" | "ziel_id">): void {
  for (const id of [b.initiator_id, b.ziel_id]) {
    try { ctx.echtzeit.an({ nutzer: id }, "spiele.brett", { beefId: b.id }); } catch { /* Echtzeit ist Zugabe, nie ein Grund zu scheitern */ }
  }
}
