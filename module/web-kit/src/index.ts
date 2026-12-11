import { z } from "zod";
import { defineModul } from "@mylib/kernel";

/**
 * Modul `web-kit`: Frontend-Bausteine ohne eigene Fachdaten (Handoff docs/kernel/module/web-kit.md).
 * Schritt 1: nur das Manifest. Keine Routen, keine Tabellen, keine Personendaten.
 * Schritt 2 hängt webLab/web-kit als Modul-UI ein; die Consent-Entscheidung schreibt dann über die
 * Einwilligungs-API des Kernels (k06), nicht selbst.
 */

/** Welche Bausteine aktiv sind. Bewegung bleibt bei prefers-reduced-motion immer aus (macht der Baustein selbst). */
export const WebKitConfig = z.object({
  consent: z.boolean().default(true),
  motion: z.boolean().default(true),
  lightbox: z.boolean().default(true),
  scroll: z.boolean().default(true),
}).strict();
export type WebKitConfig = z.output<typeof WebKitConfig>;

export default defineModul({
  name: "web-kit",
  version: "0.1.0",
  zweck: "Frontend-Bausteine ohne eigene Fachdaten: Consent-Banner, Motion, Lightbox, Scroll-Effekte.",
  status: "in-arbeit",
  bedarf: { ramMb: null, cpuKerne: null, diskMb: null, gpu: null, gemessenAm: null, messMaschine: null },
  braucht: [],
  config: WebKitConfig,
  rechte: [],
  routen: () => [],
  migrationen: [],
  ui: {},
  daten: "keine",
  smoke: async () => {},
});
