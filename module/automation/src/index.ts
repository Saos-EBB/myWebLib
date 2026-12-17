import { join } from "node:path";
import { z } from "zod";
import { defineModul } from "@mylib/kernel";
import { bench } from "./bench";
import { AutomationConfig } from "./config";
import { korrigiere, KorrekturEin } from "./labels";
import { AusloesenAus, AusloesenEin, ausloesen, beiAnfrage, db, type Ctx } from "./lauf";
import { routen } from "./routen";

/**
 * Modul `automation`: Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Handoff docs/kernel/module/automation.md).
 * Erst Regeln (Regex), das Modell nur, wo keine Regel passt (`llm.einstufen`). Korrektur durch einen Menschen = Label;
 * der Nacht-Bench setzt einen Kandidaten nur aktiv, wenn er auf dem Prüfset strikt besser ist.
 * Herkunft: neu, Idee aus instantJobbot lib/filter-streit.ts und filter-model-bench.ts (nicht kopiert).
 */
export { AutomationConfig } from "./config";
export { satzFuerId } from "./labels";

const EingestuftEvent = z.object({
  lauf: z.uuid(), quelle: z.string(), ref: z.string(), kategorie: z.string(), verfahren: z.enum(["regel", "modell"]),
}).strict();
const AktionEvent = z.object({ lauf: z.uuid(), quelle: z.string(), ref: z.string(), kategorie: z.string(), aktion: z.string() }).strict();

export default defineModul({
  name: "automation",
  version: "0.1.0",
  zweck: "Motor für Auslöser → Einstufen → Erzeugen → Aktion, mit Feedback-Schleife (Korrektur = Label, Bench entscheidet).",
  status: "live",
  bedarf: { ramMb: 12, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["llm"],
  nutzt: ["kontakt"],
  config: AutomationConfig,
  rechte: ["automation.regeln", "automation.korrigieren"],
  routen: (ctx) => routen(ctx as Ctx),
  migrationen: join(__dirname, "..", "sql"),
  ui: { admin: "./ui/admin" },
  events: {
    sendet: { "automation.eingestuft": EingestuftEvent, "automation.aktion": AktionEvent },
    hoert: { "kontakt.anfrage_eingegangen": (daten, ctx) => beiAnfrage(daten, ctx as Ctx) },
  },
  ports: {
    // Auslöser von außen (mail-eingang, auftraege): Events tragen nur IDs, der Text kommt hier mit. Prüft keine Nutzerrechte.
    ausloesen: {
      ein: AusloesenEin,
      aus: AusloesenAus,
      fn: (ein: AusloesenEin, ctx) => ausloesen(ctx as Ctx, ein),
    },
    // Der Text kommt vom Aufrufer, der ihn hat (mail-eingang). Die Person hinter der Korrektur prüft der Aufrufer.
    korrigieren: {
      ein: KorrekturEin,
      aus: z.object({ label: z.uuid() }).strict(),
      fn: (ein: KorrekturEin, ctx) => korrigiere(ctx as Ctx, ein, null),
    },
  },
  jobs: {
    bench: { cron: "17 2 * * *", policy: "singleton", handler: async (_d, ctx) => { await bench(ctx as Ctx); } },
    aufraeumen: {
      cron: "47 4 * * *",
      handler: async (_d, c0) => {
        const ctx = c0 as Ctx;
        await db(ctx).tx(null, async (c) => {
          const l = await c.query("DELETE FROM laeufe WHERE erstellt < now() - make_interval(days => $1)", [ctx.config.laeufeTage]);
          // Labels nur mit gesetzter Frist: ohne Angabe bleiben sie, die Frist legt Saos fest.
          const b = ctx.config.labelsTage === null ? undefined : await c.query("DELETE FROM labels WHERE erstellt < now() - make_interval(days => $1)", [ctx.config.labelsTage]);
          if ((l.rowCount ?? 0) + (b?.rowCount ?? 0) > 0) await ctx.audit.log(c, { aktion: "abgelaufene_geloescht", details: { laeufe: l.rowCount ?? 0, labels: b?.rowCount ?? 0 } });
        });
      },
    },
  },
  // Das Manifest ist statisch: 90 Tage ist der Standard von `laeufeTage`, die wirksame Frist steht in der Config.
  // regeln und prompt_versionen enthalten keine Personendaten und stehen darum nicht in der Liste.
  daten: [
    { tabelle: "laeufe", personenbezug: ["Referenz-ID der Quelle", "Hash des Textes"], zweck: "Nachvollziehbarkeit", aufbewahrung: { tage: 90 } },
    { tabelle: "labels", personenbezug: ["Text des Falls"], zweck: "Einstufung verbessern", aufbewahrung: "bis-loeschung" },
  ],
  // Keine Nutzer-ID in den Tabellen (wie llm): einer Person zuordnen lassen sich Läufe und Labels nicht, also gibt es nichts
  // zu exportieren oder gezielt zu löschen. Labels entfernt der Admin per Route oder die Frist `labelsTage`.
  export: async () => [],
  loeschen: async () => {},
  smoke: async (c0) => {
    const ctx = c0 as Ctx;
    if (!ctx.ports.llm?.einstufen) throw new Error("Port llm.einstufen fehlt");
    if (ctx.config.kategorien.length < 2) throw new Error("Weniger als 2 Kategorien in der Config");
    // Ohne DB (Kernel ohne Datenbank) bleibt es bei den Prüfungen oben.
    await ctx.db?.tx(null, async (c) => {
      for (const t of ["regeln", "laeufe", "labels", "prompt_versionen"]) await c.query(`SELECT 1 FROM ${t} LIMIT 1`);
    });
  },
});
