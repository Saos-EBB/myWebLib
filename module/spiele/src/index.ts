import { join } from "node:path";
import { z } from "zod";
import { defineModul } from "@mylib/kernel";
import { db, type Ctx } from "./basis";
import { beefFristen, einsatzAbgleich } from "./beef";
import { SpieleConfig } from "./config";
import { personExport, personLoeschen } from "./dsgvo";
import { MODERIEREN, routen } from "./routen";

/**
 * Modul `spiele` (Handoff docs/kernel/module/spiele.md, Plan docs/plan/status/N-spiele.md): Beef, Teeth, Badges.
 * Quelle: skeletons/s4-community/backend/src/modules/hidden/{beef,teeth,badge} (Zustandsmaschine, Spiel-Handler, Auflösung)
 * und frontend/components/beef; Socket.IO/Redis/Schedule wurden zu SSE (`ctx.echtzeit`), pg-boss-Jobs und Zeilensperren.
 * Geld nur über die Ports von `guthaben`. Geldwerte (Einsatz, Aufteilung, Kommentar-Bonus) sind `null`, bis Saos sie festlegt.
 */

export { SpieleConfig } from "./config";
export { MODERIEREN } from "./routen";

const Id = z.uuid();
const Geloescht = z.object({ id: Id });
const Ausgang = z.enum(["sieg", "unentschieden", "gekniffen"]);

export default defineModul({
  name: "spiele",
  version: "0.1.0",
  zweck: "Spielerei: Beef, Teeth, Badges.",
  status: "live",
  // Bedarf noch nicht gemessen (npm run messen), alle Werte null.
  bedarf: { ramMb: 13, cpuKerne: 0.2, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["profil", "guthaben"],
  nutzt: [],
  config: SpieleConfig,
  laufzeit: ["einsatz", "wetten", "kommentarBonus", "aufteilung"],
  rechte: [MODERIEREN],
  routen,
  migrationen: join(__dirname, "..", "sql"),
  ui: {
    seiten: "./ui/seiten",
    navigation: [{ label: "Beef", pfad: "/spiele/beef" }],
    admin: "./ui/admin",
  },
  events: {
    sendet: {
      "spiele.badge_verliehen": z.object({ userId: Id, beefId: Id, art: z.enum(["sieger", "verlierer", "feigling"]), laeuftAb: z.iso.datetime() }).strict(),
      "spiele.beef_angefragt": z.object({ beefId: Id, initiatorId: Id, zielId: Id }).strict(),
      "spiele.beef_angenommen": z.object({ beefId: Id, initiatorId: Id, zielId: Id }).strict(),
      "spiele.beef_beendet": z.object({ beefId: Id, initiatorId: Id, zielId: Id, siegerId: Id.nullable(), ausgang: Ausgang }).strict(),
    },
    hoert: {
      // Idempotent: zweimal zugestellt löscht beim zweiten Mal nichts mehr.
      "konto.geloescht": async (d, ctx) => personLoeschen(ctx, Geloescht.parse(d).id),
      // Snapshot des Anzeigenamens. Ein privates Profil wird nicht gehalten (nicht auffindbar, in Listen „unbekannt“).
      "profil.geaendert": async (d, ctx) => {
        const p = z.object({ id: Id, anzeigename: z.string().min(1).max(200), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) }).parse(d);
        await db(ctx).tx(null, (c) => p.sichtbarkeit === "privat"
          ? c.query("DELETE FROM profile WHERE user_id = $1", [p.id])
          : c.query(
            "INSERT INTO profile (user_id, anzeigename) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET anzeigename = EXCLUDED.anzeigename, aktualisiert = now()",
            [p.id, p.anzeigename]));
      },
    },
  },
  jobs: {
    // Jede Minute: Spielphase starten, Bereit-/Zug-Fristen einlösen, automatisch kneifen.
    "beef-fristen": { cron: "* * * * *", policy: "singleton", handler: async (_d, ctx) => { await beefFristen(ctx as Ctx); } },
    // Alle 5 Minuten: nach einem Absturz hängende Abbuchungen/Auszahlungen nachholen (gleiche Referenz = nie doppelt).
    "einsatz-abgleich": { cron: "*/5 * * * *", policy: "singleton", handler: async (_d, ctx) => { await einsatzAbgleich(ctx as Ctx); } },
  },
  daten: [
    { tabelle: "badges", personenbezug: ["user_id"], zweck: "Spielstand", aufbewahrung: "bis-loeschung" },
    { tabelle: "zaehne", personenbezug: ["besitzer_id", "von_user_id"], zweck: "Spielstand", aufbewahrung: "bis-loeschung" },
    { tabelle: "ketten", personenbezug: ["user_id"], zweck: "Spielstand", aufbewahrung: "bis-loeschung" },
    { tabelle: "beefs", personenbezug: ["initiator_id", "ziel_id", "sieger_id", "tldr"], zweck: "Spiel zwischen zwei Personen", aufbewahrung: "bis-loeschung" },
    { tabelle: "beef_stimmen", personenbezug: ["waehler_id"], zweck: "Wetten auf Beefs", aufbewahrung: "bis-loeschung" },
    { tabelle: "beef_kommentare", personenbezug: ["user_id", "inhalt"], zweck: "Kommentare zu Beefs", aufbewahrung: "bis-loeschung" },
    { tabelle: "beef_spiele", personenbezug: ["sieger_id"], zweck: "Spielstand eines Beefs", aufbewahrung: "bis-loeschung" },
    { tabelle: "exil", personenbezug: ["user_id"], zweck: "Sperrzeit nach einem Beef", aufbewahrung: { tage: 3 } },
    { tabelle: "profile", personenbezug: ["anzeigename"], zweck: "Anzeigename in Beef-Listen", aufbewahrung: "bis-loeschung" },
    { tabelle: "auszahlungen", personenbezug: ["user_id"], zweck: "Gutschriften aus Spielen planen und nachweisen", aufbewahrung: "bis-loeschung" },
  ],
  export: async (personId, ctx) => personExport(ctx, personId),
  loeschen: async (personId, ctx) => personLoeschen(ctx, personId),
  smoke: async (ctx) => {
    if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM beefs LIMIT 1"));
  },
});
