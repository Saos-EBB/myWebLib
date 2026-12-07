import { createHash } from "node:crypto";
import { z } from "zod";
import { Antwort } from "./http/host";
import { HttpFehler } from "./http/fehler";
import type { Route } from "./http/router";

/**
 * Wörterbücher pro Modul, vom Mandanten überschreibbar (Handoff k12 Schritt 2).
 * Ein Modul bringt `texte: { de: { danke: "Danke, {name}!" }, en: {…} }` mit. Global heißt der Schlüssel `<modul>.<schluessel>`.
 * Der Mandant überschreibt in tenant.json `texte: { de: { "kontakt.danke": "…" } }`.
 * Beim Start muss jede Sprache aus `sprachen` jeden Schlüssel haben, mit denselben {Platzhaltern}: sonst startet der Kernel nicht.
 * Vorbilder: Reusable i18n-typisierte-woerterbuecher, standardtexte-ueberschreiben.
 */

export const SPRACHE = /^[a-z]{2}$/;
const SCHLUESSEL = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/;
export const WoerterbuchSchema = z.record(z.string().regex(SCHLUESSEL, "Schlüssel a-z, Ziffern, _ und ."), z.string().max(5000));
export const TexteSchema = z.record(z.string().regex(SPRACHE, "Sprache als zwei Kleinbuchstaben"), WoerterbuchSchema);
export type Texte = Readonly<Record<string, Readonly<Record<string, string>>>>;

const platzhalter = (t: string) => [...new Set([...t.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!))].sort().join(",");

/** Setzt {name}-Platzhalter ein. Fehlt ein Wert, wirft es: lieber im Test rot als „Hallo {name}“ beim Kunden. */
export function formatiere(text: string, werte: Readonly<Record<string, string | number>> = {}): string {
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k: string) => {
    const v = werte[k];
    if (v === undefined) throw new Error(`Platzhalter {${k}} ohne Wert`);
    return String(v);
  });
}

export interface TexteErgebnis {
  readonly sprachen: readonly string[];
  /** Sprache → globaler Schlüssel → Text. */
  readonly woerterbuecher: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly fehler: readonly string[];
}

/**
 * `sprachen[0]` ist die Grundsprache. Vollständig sein muss jede Sprache in `sprachen`: alle Schlüssel aller Sprachen
 * des Moduls, aus Modul oder Mandant. Überschreiben unbekannter Schlüssel ist ein Fehler (Tippfehler fallen auf).
 */
export function baueTexte(module: readonly { name: string; texte?: Texte }[], mandant: Texte, sprachen: readonly string[]): TexteErgebnis {
  const fehler: string[] = [];
  const wb: Record<string, Record<string, string>> = Object.fromEntries(sprachen.map((s) => [s, {}]));
  const alle = new Map<string, string>(); // globaler Schlüssel → Referenztext (für Platzhalter)
  for (const m of module) {
    const t = m.texte ?? {};
    const schluessel = new Set(Object.values(t).flatMap((w) => Object.keys(w)));
    for (const k of schluessel) {
      const ref = Object.values(t).map((w) => w[k]).find((x) => x !== undefined)!;
      alle.set(`${m.name}.${k}`, ref);
      for (const s of sprachen) if (t[s]?.[k] !== undefined) wb[s]![`${m.name}.${k}`] = t[s]![k]!;
    }
    for (const [s, w] of Object.entries(t)) {
      for (const [k, v] of Object.entries(w)) {
        if (platzhalter(v) !== platzhalter(alle.get(`${m.name}.${k}`)!)) fehler.push(`Modul '${m.name}' texte.${s}.${k}: Platzhalter {${platzhalter(v)}} statt {${platzhalter(alle.get(`${m.name}.${k}`)!)}}`);
      }
    }
  }
  for (const [s, w] of Object.entries(mandant)) {
    if (!sprachen.includes(s)) { fehler.push(`tenant.json texte.${s}: Sprache steht nicht in sprachen`); continue; }
    for (const [k, v] of Object.entries(w)) {
      const ref = alle.get(k);
      if (ref === undefined) { fehler.push(`tenant.json texte.${s}.${k}: Schlüssel gibt es nicht`); continue; }
      if (platzhalter(v) !== platzhalter(ref)) fehler.push(`tenant.json texte.${s}.${k}: Platzhalter {${platzhalter(v)}} statt {${platzhalter(ref)}}`);
      wb[s]![k] = v;
    }
  }
  for (const s of sprachen) {
    for (const k of alle.keys()) if (wb[s]![k] === undefined) fehler.push(`Text '${k}' fehlt in Sprache '${s}' (Modul oder tenant.json texte.${s})`);
  }
  return { sprachen, woerterbuecher: wb, fehler };
}

/** GET /api/kernel/texte/:sprache, öffentlich, ETag/304. */
export function texteRoute(t: TexteErgebnis): Route {
  const fertig = new Map(t.sprachen.map((s) => {
    const body = Buffer.from(JSON.stringify(t.woerterbuecher[s]));
    return [s, { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"` }];
  }));
  return {
    methode: "GET", pfad: "/api/kernel/texte/:sprache", oeffentlich: true,
    handler: (a) => {
      const f = fertig.get(a.params.sprache!);
      if (!f) throw new HttpFehler("nicht_gefunden", "Sprache gibt es hier nicht");
      const kopf = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=300", ETag: f.etag };
      return a.req.headers["if-none-match"] === f.etag ? new Antwort(304, undefined, kopf) : new Antwort(200, f.body, kopf);
    },
  };
}

/** Typisierter Zugriff im Modul: `const t = woerterbuch(texte.de)` → `t("danke", { name })` prüft den Schlüssel beim Kompilieren. */
export function woerterbuch<W extends Readonly<Record<string, string>>>(w: W): (k: keyof W & string, werte?: Readonly<Record<string, string | number>>) => string {
  return (k, werte) => formatiere(w[k]!, werte);
}
