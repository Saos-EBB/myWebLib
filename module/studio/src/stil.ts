import { createHash } from "node:crypto";
import { z } from "zod";
import { FARBEN_HELL, KONTRAST_PAARE, kontrastWarnungen } from "@mylib/kernel";

/**
 * Stil im Rahmen (docs/kernel/module/studio.md): der Owner ändert nur Farb-Tokens aus `config.farben` und wählt
 * ein Layout aus `config.layouts`. Alles andere (Schrift, Größen, Abstände) ist nicht änderbar.
 * Kontrastformel und Paare kommen aus dem Kernel (theme.ts), hier wird nur die Basis plus Entwurf geprüft.
 */

export const FARBNAMEN = Object.keys(FARBEN_HELL) as (keyof typeof FARBEN_HELL)[];
export const LOOKS = ["hell", "dunkel"] as const;
type Look = (typeof LOOKS)[number];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const LAYOUT = /^[a-z][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;

/** Was in der Datenbank als Inhalt einer Stil-Version steht. */
export const StilInhalt = z.object({
  hell: z.record(z.string(), z.string()).optional(),
  dunkel: z.record(z.string(), z.string()).optional(),
  layout: z.string().max(100).optional(),
}).strict();
export type StilInhalt = z.output<typeof StilInhalt>;

export interface StilGrenzen {
  readonly farben: readonly string[];
  readonly layouts: readonly string[];
}
export type Theme = Readonly<{ hell: Readonly<Record<string, string>>; dunkel: Readonly<Record<string, string>> }>;
export interface StilFehler { readonly pfad: string; readonly nachricht: string }

/** Leere Einträge sind erlaubt und heißen „Standard des Mandanten“. */
export function pruefeStil(stil: StilInhalt, grenzen: StilGrenzen, basis: Theme): StilFehler[] {
  const fehler: StilFehler[] = [];
  const gesetzt: Record<Look, Record<string, string>> = { hell: {}, dunkel: {} };
  for (const look of LOOKS) {
    for (const [name, wert] of Object.entries(stil[look] ?? {})) {
      if (!grenzen.farben.includes(name)) { fehler.push({ pfad: `${look}.${name}`, nachricht: `Farbe '${name}' darf nicht geändert werden` }); continue; }
      if (!HEX.test(wert)) { fehler.push({ pfad: `${look}.${name}`, nachricht: "Farbe nur als Hex (#rgb oder #rrggbb)" }); continue; }
      gesetzt[look][name] = wert;
    }
  }
  if (stil.layout !== undefined && !grenzen.layouts.includes(stil.layout)) {
    fehler.push({ pfad: "layout", nachricht: `Layout '${stil.layout}' steht nicht zur Auswahl` });
  }
  if (fehler.length) return fehler;

  const wirksam = { hell: { ...basis.hell, ...gesetzt.hell }, dunkel: { ...basis.dunkel, ...gesetzt.dunkel } };
  // Partnerfarbe muss Hex sein, sonst kann der Kontrast nicht geprüft werden (der Kernel überspringt sie still).
  for (const look of LOOKS) {
    for (const [text, flaeche] of KONTRAST_PAARE) {
      const geaendert = text in gesetzt[look] ? text : flaeche in gesetzt[look] ? flaeche : undefined;
      if (!geaendert) continue;
      const partner = geaendert === text ? flaeche : text;
      if (!HEX.test(wirksam[look][partner] ?? "")) {
        fehler.push({ pfad: `${look}.${geaendert}`, nachricht: `Kontrast nicht prüfbar: Partnerfarbe '${partner}' ist kein Hex-Wert` });
      }
    }
  }
  // Nur neue Verstöße zählen: Schwächen, die der Mandant schon in seiner Basis hat, blockieren den Owner nicht.
  const schonDa = new Set(kontrastWarnungen(basis));
  for (const w of kontrastWarnungen(wirksam)) {
    if (schonDa.has(w)) continue;
    const look = w.startsWith("theme dunkel") ? "dunkel" : "hell";
    fehler.push({ pfad: look, nachricht: w.replace(/^theme (hell|dunkel): /, "Kontrast zu schwach: ") });
  }
  return fehler;
}

/** Freigegebene Abweichungen als CSS, nur erlaubte Farben mit Hex-Wert (auch wenn die Config inzwischen enger ist). */
export function stilCss(stil: StilInhalt | undefined, grenzen: StilGrenzen): string {
  if (!stil) return "";
  const werte = (look: Look) => Object.entries(stil[look] ?? {})
    .filter(([n, v]) => grenzen.farben.includes(n) && (FARBNAMEN as string[]).includes(n) && HEX.test(v))
    .map(([n, v]) => `--${n}:${v}`).join(";");
  const hell = werte("hell");
  const dunkel = werte("dunkel");
  return [
    hell && `:root,:root[data-look="hell"]{${hell}}`,
    dunkel && `@media (prefers-color-scheme:dark){:root:not([data-look="hell"]){${dunkel}}}`,
    dunkel && `:root[data-look="dunkel"]{${dunkel}}`,
  ].filter(Boolean).map((z) => z + "\n").join("");
}

export const etagVon = (css: string) => `"${createHash("sha256").update(css).digest("base64url").slice(0, 22)}"`;

/** Layout nur, wenn es (noch) zur Auswahl steht. */
export function aktivesLayout(stil: StilInhalt | undefined, grenzen: StilGrenzen): string | undefined {
  return stil?.layout !== undefined && grenzen.layouts.includes(stil.layout) ? stil.layout : undefined;
}
