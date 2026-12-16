import { Readable } from "node:stream";
import NodeClam from "clamscan";
import { z } from "zod";
import { defineModul, type ModulKontext } from "@mylib/kernel";

/**
 * Modul `virenscan` (Zusatzmodul A2v): prüft Bytes über clamd (INSTREAM, Unix-Socket) mit dem npm-Client `clamscan`
 * (MIT). ClamAV selbst (GPLv2) wird nur als Dienst aufgerufen, nie mitgeliefert (docs/kernel/module/virenscan.md).
 * Es importiert kein anderes Modul: Aufrufer (upload) kommen über den Port `pruefe`.
 */
export const VirenscanConfig = z.object({
  /** Pfad zum clamd-Unix-Socket (`LocalSocket` in clamd.conf). */
  socket: z.string().min(1),
  /** Admin-Adresse für Meldungen bei Fund und Scan-Fehler; Wert legt der Betreiber fest. */
  meldenAn: z.email(),
  /** Zeitlimit je Prüfung (technischer Standard). */
  timeoutMs: z.number().int().min(100).max(600_000).default(30_000),
}).strict();
export type VirenscanConfig = z.output<typeof VirenscanConfig>;
type Ctx = ModulKontext<VirenscanConfig>;

const Meldung = z.object({ id: z.uuid(), grund: z.string().max(200) }).strict();

type Ergebnis = { ergebnis: "sauber" | "infiziert" | "fehler"; signatur?: string };

/**
 * clamscan liefert das Ergebnis erst, wenn clamd die Verbindung schließt (FIN); bei Stille greift sein Leerlauf-Timeout
 * (`timeoutMs`) und das Ergebnis ist dann `fehler`. Die äußere Frist liegt darüber, damit clamscan zuerst antwortet.
 */
const FRIST_PUFFER_MS = 2000;

/** Fragt clamd. Jede Abweichung (Socket weg, Timeout, unklare Antwort) wird zu `fehler`, nie zu `sauber`. */
async function frageClamd(cfg: VirenscanConfig, bytes: Buffer): Promise<Ergebnis> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const lauf = (async (): Promise<Ergebnis> => {
      const clam = await new NodeClam().init({
        removeInfected: false, quarantineInfected: false, debugMode: false, scanRecursively: false,
        clamscan: { active: false },
        clamdscan: { socket: cfg.socket, timeout: cfg.timeoutMs, localFallback: false, bypassTest: true, active: true },
        preference: "clamdscan",
      });
      const r = await clam.scanStream(Readable.from([bytes]));
      if (r.isInfected === true) return { ergebnis: "infiziert", signatur: r.viruses[0] ?? "unbekannt" };
      if (r.isInfected === false) return { ergebnis: "sauber" };
      return { ergebnis: "fehler" };
    })();
    lauf.catch(() => {});
    const frist = new Promise<Ergebnis>((ok) => { timer = setTimeout(() => ok({ ergebnis: "fehler" }), cfg.timeoutMs + FRIST_PUFFER_MS); });
    return await Promise.race([lauf, frist]);
  } catch {
    return { ergebnis: "fehler" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function melde(ctx: Ctx, aktion: "infiziert" | "scan_fehler", id: string, grund: string): Promise<void> {
  if (!ctx.db) throw new Error("virenscan braucht eine Datenbank");
  // Mail und Audit in einer Transaktion; die Mail trägt nur ID und Grund, nie Dateiinhalt oder -namen.
  await ctx.db.tx(null, async (c) => {
    await ctx.mail.senden(c, aktion === "infiziert" ? "fund" : "scan-fehler", ctx.config.meldenAn, { id, grund }, { schluessel: `${aktion}-${id}` });
    await ctx.audit.log(c, { aktion, ziel: id, details: { grund } });
  });
}

export default defineModul({
  name: "virenscan",
  version: "0.1.0",
  zweck: "Prüft hochgeladene Dateien über clamd (Port pruefe) und meldet Funde und Fehler an den Admin.",
  status: "live",
  bedarf: { ramMb: 2, cpuKerne: 0.1, diskMb: 0, gpu: false, gemessenAm: "2026-12-11", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.6-200.fc44.x86_64" },
  braucht: [],
  config: VirenscanConfig,
  rechte: [],
  routen: () => [],
  migrationen: [],
  ui: {},
  ports: {
    pruefe: {
      ein: z.object({ id: z.uuid(), bytes: z.instanceof(Buffer) }),
      aus: z.object({ ergebnis: z.enum(["sauber", "infiziert", "fehler"]), signatur: z.string().optional() }),
      fn: async ({ id, bytes }: { id: string; bytes: Buffer }, c) => {
        const ctx = c as Ctx;
        const r = await frageClamd(ctx.config, bytes);
        if (r.ergebnis === "infiziert") await melde(ctx, "infiziert", id, `Signatur ${r.signatur ?? "unbekannt"}`);
        else if (r.ergebnis === "fehler") await melde(ctx, "scan_fehler", id, "clamd nicht erreichbar, Zeitüberschreitung oder unklare Antwort");
        return r;
      },
    },
  },
  mails: {
    fund: {
      daten: Meldung,
      erstelle: (d: z.output<typeof Meldung>, ctx) => {
        const b = ctx.mail.bausteine;
        return {
          betreff: "Virus in einer hochgeladenen Datei gefunden",
          ...ctx.mail.layout({
            titel: "Virus gefunden",
            vorschau: "Eine Datei wurde gelöscht.",
            grund: "Du bekommst diese Mail als Admin dieser Seite.",
            inhalt: [b.absatz("Eine hochgeladene Datei wurde als infiziert erkannt und gelöscht. Der Eintrag bleibt in der Datenbank."), b.fakten([["Datei-ID", d.id], ["Befund", d.grund]])],
          }),
        };
      },
    },
    "scan-fehler": {
      daten: Meldung,
      erstelle: (d: z.output<typeof Meldung>, ctx) => {
        const b = ctx.mail.bausteine;
        return {
          betreff: "Virenscan nicht möglich",
          ...ctx.mail.layout({
            titel: "Virenscan nicht möglich",
            vorschau: "Eine Datei ist gesperrt.",
            grund: "Du bekommst diese Mail als Admin dieser Seite.",
            inhalt: [b.absatz("Eine hochgeladene Datei konnte nicht geprüft werden. Sie bleibt gesperrt, bis der Scan klappt. Bitte clamd prüfen."), b.fakten([["Datei-ID", d.id], ["Grund", d.grund]])],
          }),
        };
      },
    },
  },
  daten: "keine",
  // Selbsttest nach dem Deploy: ohne erreichbaren clamd bleibt jede Datei gesperrt. Gleicher Weg wie `pruefe`, aber ohne
  // Mail und Audit. Bewusst kein EICAR im ausgelieferten Code (ein Virenscanner auf dem Server würde die App-Dateien melden).
  smoke: async (ctx) => {
    const r = await frageClamd((ctx as Ctx).config, Buffer.from("smoke"));
    if (r.ergebnis !== "sauber") throw new Error("clamd nicht bereit");
  },
});
