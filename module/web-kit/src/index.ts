import { z } from "zod";
import { defineModul } from "@mylib/kernel";

/**
 * Modul `web-kit`: Frontend-Bausteine ohne eigene Fachdaten (Handoff docs/kernel/module/web-kit.md).
 * Keine Routen, keine Tabellen, keine Personendaten. Die Bausteine liegen in `ui/` (Export `@mylib/modul-web-kit/ui`),
 * die App bindet sie direkt ein. Die Consent-Entscheidung schreibt über die Einwilligungs-API des Kernels (k06),
 * nicht selbst. Herkunft der Bausteine: webLab/web-kit (kev.dev, kev-less, kev-legacy), siehe Dateikommentare in `ui/`.
 */

/** Welche Bausteine aktiv sind. Bewegung bleibt bei prefers-reduced-motion immer aus (macht der Baustein selbst). */
export const WebKitConfig = z.object({
  consent: z.boolean().default(true),
  motion: z.boolean().default(true),
  lightbox: z.boolean().default(true),
  scroll: z.boolean().default(true),
}).strict();
export type WebKitConfig = z.output<typeof WebKitConfig>;

/** Liest `tenant.module["web-kit"]` (z. B. beim Build der App); fehlender Eintrag = Standard, Tippfehler wirft. */
export function leseWebKitConfig(roh: unknown): WebKitConfig {
  return WebKitConfig.parse(roh === undefined ? {} : roh);
}

export default defineModul({
  name: "web-kit",
  version: "0.1.0",
  zweck: "Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.",
  status: "live",
  bedarf: { ramMb: 1, cpuKerne: 0.1, diskMb: 0, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: WebKitConfig,
  rechte: [],
  routen: () => [],
  migrationen: [],
  ui: {},
  daten: "keine",
  /** Keine Außenabhängigkeit: prüft nur, dass die Standard-Config gültig ist. */
  smoke: async () => { leseWebKitConfig({}); },
});
