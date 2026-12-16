import { join } from "node:path";
import { z } from "zod";
import { defineModul } from "@mylib/kernel";
import { AuftraegeConfig, REGELN } from "./config";
import { einstufen } from "./einstufen";
import { aufraeumen, engpass } from "./jobs";
import { routen } from "./routen";
import { exportiere, personEntfernen } from "./team";
import { type Ctx } from "./zuweisen";

/**
 * Modul `auftraege`: Aufträge einstufen (KI über automation) und nach Regeln verteilen (keine KI), Warnung bei Unterbelegung
 * (Handoff docs/kernel/module/auftraege.md). Keine Leistungsdaten: kein Abschlusszeitpunkt, keine Dauer, keine Quoten, keine Rangliste.
 * Herkunft: neu; Muster aus Reusable nur als Idee (zustandsautomat-als-uebergangstabelle).
 */
export { AuftraegeConfig } from "./config";

const Regel = z.enum([...REGELN, "manuell"]);

export default defineModul({
  name: "auftraege",
  version: "0.1.0",
  zweck: "Aufträge einstufen (KI über automation) und nach Regeln verteilen (keine KI), Warnung bei Unterbelegung.",
  status: "live",
  bedarf: { ramMb: 22, cpuKerne: 0.5, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["automation"],
  nutzt: ["kalender"],
  config: AuftraegeConfig,
  laufzeit: ["reihenfolge", "anforderungen"],
  rechte: ["auftraege.verwalten", "auftraege.regeln", "auftraege.bearbeiten"],
  routen: (ctx) => routen(ctx as Ctx),
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    seiten: "./ui/seiten",
    admin: "./ui/admin",
    navigation: [{ label: "Aufträge", pfad: "/auftraege", recht: "auftraege.bearbeiten" }],
  },
  events: {
    sendet: {
      "auftraege.zugewiesen": z.object({ auftrag: z.uuid(), person: z.uuid(), regel: Regel }).strict(),
      "auftraege.abgeschlossen": z.object({ auftrag: z.uuid(), kategorie: z.string().nullable() }).strict(),
      "auftraege.engpass": z.object({ anzahl: z.number().int().positive(), kategorien: z.array(z.string()) }).strict(),
    },
    hoert: {
      "konto.geloescht": async (daten, ctx) => {
        await personEntfernen(ctx as Ctx, z.object({ id: z.uuid() }).parse(daten).id, null, false);
      },
    },
  },
  jobs: {
    einstufen: {
      policy: "short",
      versuche: 3,
      handler: async (daten, ctx) => { await einstufen(ctx as Ctx, z.object({ auftrag: z.uuid() }).parse(daten).auftrag); },
    },
    engpass: { cron: "13 6 * * *", policy: "singleton", handler: async (_d, ctx) => { await engpass(ctx as Ctx); } },
    aufraeumen: { cron: "43 4 * * *", policy: "singleton", handler: async (_d, ctx) => { await aufraeumen(ctx as Ctx); } },
  },
  // Das Manifest ist statisch: ohne `aufbewahrungTage` (Standard null) bleiben Aufträge und Zuweisungen bis zur Löschung.
  daten: [
    { tabelle: "personen", personenbezug: ["person_id", "Anzeigename"], zweck: "Arbeitsverteilung", aufbewahrung: "bis-loeschung" },
    { tabelle: "qualifikationen", personenbezug: ["person_id", "Qualifikation"], zweck: "fachliche Voraussetzung", aufbewahrung: "bis-loeschung" },
    { tabelle: "zuweisungen", personenbezug: ["person_id", "Regel", "Grund", "Rückgabegrund"], zweck: "Arbeitsverteilung", aufbewahrung: "bis-loeschung" },
    { tabelle: "auftraege", personenbezug: ["Auftragstext (kann Kundendaten enthalten)"], zweck: "Arbeitsverteilung", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => exportiere(ctx as Ctx, personId),
  loeschen: async (personId, ctx) => { await personEntfernen(ctx as Ctx, personId, null, false); },
  smoke: async (c0) => {
    const ctx = c0 as Ctx;
    if (!ctx.ports.automation?.ausloesen) throw new Error("Port automation.ausloesen fehlt");
    // Ohne DB (Kernel ohne Datenbank) bleibt es bei der Prüfung oben. Das Modell wird nicht gerufen.
    await ctx.db?.tx(null, async (c) => {
      for (const t of ["personen", "qualifikationen", "auftraege", "zuweisungen"]) await c.query(`SELECT 1 FROM ${t} LIMIT 1`);
    });
  },
});
