import { createHash } from "node:crypto";
import { z } from "zod";
import { HttpFehler, type ModulKontext } from "@mylib/kernel";
import type { AutomationConfig } from "./config";

/**
 * Ein Lauf: Regeln (Regex) zuerst, das Modell nur, wo keine Regel passt. Gespeichert wird nie der Text, nur sein Hash.
 * Erzeugen ist ein eigener Schritt nach dem Speichern; der Entwurf geht nur als Rückgabe an den Aufrufer.
 */
export type Ctx = ModulKontext<AutomationConfig>;

export const Quelle = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
export const MAX_TEXT = 20_000;
export const AusloesenEin = z.object({
  quelle: Quelle,
  ref: z.string().min(1).max(200),
  text: z.string().min(1).max(MAX_TEXT),
  erzeugen: z.boolean().optional(),
}).strict();
export type AusloesenEin = z.output<typeof AusloesenEin>;
export const Verfahren = z.enum(["regel", "modell", "fehler"]);
export const AusloesenAus = z.object({
  lauf: z.uuid(),
  kategorie: z.string().nullable(),
  verfahren: Verfahren,
  entwurf: z.string().nullable(),
}).strict();
export type AusloesenAus = z.output<typeof AusloesenAus>;

export const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

export function db(ctx: Ctx) {
  if (!ctx.db) throw new HttpFehler("intern", "automation läuft ohne DB");
  return ctx.db;
}

type Einstufen = (ein: { text: string; labels: string[] }) => Promise<{ label: string }>;
type Erzeugen = (ein: { nachrichten: { rolle: "system" | "nutzer"; text: string }[] }) => Promise<{ text: string }>;
export function llmPort<K extends "einstufen" | "erzeugen">(ctx: Ctx, name: K): K extends "einstufen" ? Einstufen : Erzeugen {
  const f = ctx.ports.llm?.[name];
  if (!f) throw new Error(`llm.${name} fehlt`);
  return f as never;
}

/** Kontext (aktive Prompt-Version) vor den Text; ohne Kontext nur der Text. */
export const mitKontext = (kontext: string | null | undefined, text: string) => (kontext ? `${kontext}\n\n${text}` : text);

interface RegelZeile { id: string; muster: string; gross_klein: boolean; kategorie: string }

function ersteRegel(regeln: readonly RegelZeile[], namen: ReadonlySet<string>, text: string): RegelZeile | undefined {
  for (const r of regeln) {
    if (!namen.has(r.kategorie)) continue;
    try {
      // `u` immer; ohne gross_klein zusätzlich `i`. Ein kaputtes Muster (z. B. nach Config-Änderung) wird übersprungen.
      if (new RegExp(r.muster, r.gross_klein ? "u" : "iu").test(text)) return r;
    } catch { /* übersprungen */ }
  }
  return undefined;
}

interface LaufZeile { id: string; kategorie: string | null; verfahren: "regel" | "modell" | "fehler" }
const alsAntwort = (z: LaufZeile): AusloesenAus => ({ lauf: z.id, kategorie: z.kategorie, verfahren: z.verfahren, entwurf: null });

export async function ausloesen(ctx: Ctx, ein: AusloesenEin): Promise<AusloesenAus> {
  const bestehend = async () => (await db(ctx).tx(null, (c) => c.query<LaufZeile>(
    "SELECT id, kategorie, verfahren FROM laeufe WHERE quelle = $1 AND ref = $2", [ein.quelle, ein.ref]))).rows[0];
  const schon = await bestehend();
  if (schon) return alsAntwort(schon);

  const namen = ctx.config.kategorien.map((k) => k.name);
  const regeln = (await db(ctx).tx(null, (c) => c.query<RegelZeile>(
    "SELECT id, muster, gross_klein, kategorie FROM regeln WHERE aktiv ORDER BY prio, erstellt"))).rows;
  const regel = ersteRegel(regeln, new Set(namen), ein.text);

  let kategorie: string | null = null;
  let verfahren: "regel" | "modell" | "fehler" = "fehler";
  let promptId: string | null = null;
  if (regel) {
    kategorie = regel.kategorie;
    verfahren = "regel";
  } else {
    const aktiv = (await db(ctx).tx(null, (c) => c.query<{ id: string; kontext: string }>(
      "SELECT id, kontext FROM prompt_versionen WHERE status = 'aktiv'"))).rows[0];
    try {
      const { label } = await llmPort(ctx, "einstufen")({ text: mitKontext(aktiv?.kontext, ein.text), labels: namen });
      if (namen.includes(label)) {
        kategorie = label;
        verfahren = "modell";
        promptId = aktiv?.id ?? null;
      }
    } catch (e) {
      // Nie Text oder Meldung ins Log: nur die Art des Fehlers.
      ctx.log("warn", "automation: Einstufen fehlgeschlagen", { quelle: ein.quelle, fehler: (e as Error).name });
    }
  }

  const aktion = ctx.config.kategorien.find((k) => k.name === kategorie)?.aktion;
  const id = await db(ctx).tx(null, async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO laeufe (quelle, ref, text_sha256, kategorie, verfahren, regel_id, prompt_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (quelle, ref) DO NOTHING RETURNING id`,
      [ein.quelle, ein.ref, sha256(ein.text), kategorie, verfahren, regel?.id ?? null, promptId]);
    const neu = r.rows[0]?.id;
    if (!neu) return null;
    if (kategorie !== null && verfahren !== "fehler") {
      const basis = { lauf: neu, quelle: ein.quelle, ref: ein.ref, kategorie };
      await ctx.events.senden(c, "automation.eingestuft", { ...basis, verfahren });
      if (aktion) await ctx.events.senden(c, "automation.aktion", { ...basis, aktion });
    }
    await ctx.audit.log(c, { aktion: "eingestuft", ziel: neu, details: { quelle: ein.quelle, kategorie, verfahren } });
    return neu;
  });
  if (id === null) {
    // Parallel angelegt: der andere Lauf gilt, kein zweites Event.
    const z = await bestehend();
    if (!z) throw new Error("Lauf nicht gefunden");
    return alsAntwort(z);
  }

  let entwurf: string | null = null;
  const prompt = ctx.config.kategorien.find((k) => k.name === kategorie)?.prompt;
  if (ein.erzeugen && prompt) {
    try {
      entwurf = (await llmPort(ctx, "erzeugen")({ nachrichten: [{ rolle: "system", text: prompt }, { rolle: "nutzer", text: ein.text }] })).text;
    } catch (e) {
      ctx.log("warn", "automation: Erzeugen fehlgeschlagen", { quelle: ein.quelle, fehler: (e as Error).name });
    }
  }
  return { lauf: id, kategorie, verfahren, entwurf };
}

/** Hörer `kontakt.anfrage_eingegangen`: das Event trägt nur die ID, den Text liest der Port von kontakt. Idempotent über (quelle, ref). */
export async function beiAnfrage(daten: unknown, ctx: Ctx): Promise<void> {
  const { id } = z.object({ id: z.uuid() }).parse(daten);
  const lesen = ctx.ports.kontakt?.anfrage_lesen;
  if (!lesen) return;
  const a = (await lesen({ id })) as { nachricht: string } | null;
  if (!a) return;
  await ausloesen(ctx, { quelle: "kontakt", ref: id, text: a.nachricht.slice(0, MAX_TEXT) });
}
