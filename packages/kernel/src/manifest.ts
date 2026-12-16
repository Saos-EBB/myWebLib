import { z, type ZodType } from "zod";
import type { Log } from "./http/host";
import type { Route } from "./http/router";
import type { PoolClient } from "pg";
import type { ModuleDb } from "./db/module-db";
import { MODULE_NAME } from "./module";
import { TexteSchema } from "./texte";
import type { MailVersand } from "./mail";
import type { EchtzeitKontext } from "./echtzeit";

/**
 * Manifest eines Moduls: der Vertrag mit dem Kernel (Chat „Tschobbot“ Nachr. 27–39, docs/kernel/manifest.md).
 * Ein Modul ohne gültiges Manifest wird nicht geladen.
 */

/** Was ein Modul beim Start vom Kernel bekommt. Weitere Dienste (events, jobs, mail …) kommen mit k04–k10 dazu. */
export interface ModulKontext<C = unknown> {
  readonly name: string;
  readonly config: C;
  /** Nur gesetzt, wenn der Kernel mit DB startet. */
  readonly db: ModuleDb | undefined;
  readonly secrets: Readonly<Record<string, string>>;
  readonly log: Log;
  readonly events: Events;
  readonly jobs: Jobs;
  /** k10: Mail über die Outbox des Kernels, in der eigenen Transaktion. */
  readonly mail: MailVersand;
  /** k08: an Nutzer oder Recht per SSE, Event mit eigenem Präfix. Nur an gerade verbundene (plus Puffer für Reconnects). */
  readonly echtzeit: EchtzeitKontext;
  /** k09: Config mit den Laufzeit-Einstellungen des Owners (nur Felder aus `laufzeit`). Ohne `laufzeit` = config. */
  readonly einstellungen: Einstellungen<C>;
  /** k07: append-only Audit-Log (kernel.audit). */
  readonly audit: Audit;
  /** k12: wirksame Theme-Werte (Standard + tenant.json), nur lesend. Das Laufzeit-Theme bleibt beim Kernel. */
  readonly theme: Readonly<{ hell: Readonly<Record<string, string>>; dunkel: Readonly<Record<string, string>> }>;
  /** k12: eigener Text in der Sprache (Standard: Grundsprache des Mandanten), mit Überschreibung aus tenant.json. Unbekannter Schlüssel wirft. */
  text(schluessel: string, werte?: Readonly<Record<string, string | number>>, sprache?: string): string;
  /** AP: Ports der aktiven Anbieter aus `braucht`/`nutzt`, `ctx.ports.<anbieter>.<name>(ein)`. Nicht aktiver Anbieter: Schlüssel fehlt. */
  readonly ports: Readonly<Record<string, Readonly<Record<string, (ein: unknown) => Promise<unknown>>>>>;
}

/** AP: Funktion, die ein Modul anderen Modulen anbietet. `fn` läuft mit dem Kontext des Anbieters; Rechte prüft der Aufrufer. */
export interface PortDefinition<C = unknown> {
  readonly ein: ZodType;
  readonly aus: ZodType;
  readonly fn: (ein: any, ctx: ModulKontext<C>) => unknown;
}

export interface Events {
  /**
   * Schreibt das Event in die Transaktion `c` des Moduls (aus ctx.db.tx). Es wird erst nach dem Commit verteilt;
   * rollt die tx zurück, gibt es das Event nicht. Name muss in `events.sendet` stehen, Daten passen zum Schema.
   */
  senden(c: PoolClient, name: string, daten: unknown): Promise<void>;
}

export interface Einstellungen<C> {
  /** tenant.json + Änderungen des Owners, durch das config-Schema geprüft. Andere Prozesse: spätestens nach 30 s aktuell. */
  lesen(): Promise<C>;
}

export interface AuditEintrag {
  /** Was passiert ist, mit Ergebnis: `gesperrt`, `rolle_geaendert`, `reset_fehlgeschlagen` (a-z, 0-9, _). */
  readonly aktion: string;
  /** Woran (Nutzer-ID, Rollenname …), höchstens 200 Zeichen. */
  readonly ziel?: string;
  /** Pflicht bei Admin-Eingriffen, höchstens 500 Zeichen. */
  readonly grund?: string;
  /** Keine Geheimnisse (Token, Passwort, neue Adresse im Klartext). */
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface Audit {
  /**
   * Schreibt eine Zeile in kernel.audit, in der Transaktion `c` (aus ctx.db.tx): Rollback nimmt sie mit, ein
   * Fehler beim Schreiben lässt die Aktion scheitern. Modul (Rolle) und Akteur (userId der tx) setzt die DB selbst.
   */
  log(c: PoolClient, eintrag: AuditEintrag): Promise<void>;
}

export interface JobOptionen {
  /** Mit policy short/singleton/stately: höchstens ein wartender Job pro Schlüssel. */
  readonly schluessel?: string;
  readonly startNachSekunden?: number;
}

export interface Jobs {
  /** Stellt einen eigenen Job (`jobs.<name>`) in die Queue. Liefert die Job-ID oder null, wenn ein Job mit gleichem Schlüssel wartet. */
  senden(name: string, daten?: object, opt?: JobOptionen): Promise<string | null>;
}

export interface JobDefinition<C = unknown> {
  /** Muss idempotent sein: pg-boss liefert mindestens einmal. */
  readonly handler: (daten: unknown, ctx: ModulKontext<C>) => Promise<void>;
  /** Cron in der Zeitzone des Kernels (Standard Europe/Vienna). */
  readonly cron?: string;
  readonly policy?: "standard" | "short" | "singleton" | "stately";
  readonly versuche?: number;
}

export interface MailInhalt {
  readonly betreff: string;
  readonly text: string;
  readonly html?: string;
  /** Nur List-Unsubscribe und List-Unsubscribe-Post (MAIL_HEADER), ohne Zeilenumbrüche. Sonst wird die Mail beim Versand `tot`. */
  readonly header?: Readonly<Record<string, string>>;
  /**
   * Beim Versand erzeugt, nicht in der Outbox gespeichert (z. B. PDF aus unveränderlichen Daten). Nur Typen aus
   * MAIL_ANHANG_TYPEN, höchstens MAIL_ANHANG_MAX; sonst wird die Mail `tot`.
   */
  readonly anhaenge?: readonly { readonly name: string; readonly typ: string; readonly inhalt: Buffer }[];
}

export interface MailVorlage<C = unknown> {
  readonly daten: ZodType;
  /** Liefert Betreff, Text und optional HTML. Muss mit denselben Daten immer dasselbe liefern. */
  readonly erstelle: (daten: any, ctx: ModulKontext<C>) => MailInhalt | Promise<MailInhalt>;
  /** true: Die Daten enthalten Geheimnisse (z. B. Einmal-Token). Der Kernel setzt `daten` in der Outbox nach `gesendet` und bei `tot` auf `{}`; bei `wartet` bleiben sie für den nächsten Versuch. */
  readonly sensibel?: boolean;
}

export type Aufbewahrung = "gesetzlich" | "bis-loeschung" | { readonly tage: number };

export interface DatenEintrag {
  readonly tabelle: string;
  readonly personenbezug: readonly string[];
  readonly zweck: string;
  readonly aufbewahrung: Aufbewahrung;
}

export interface NavigationsEintrag {
  readonly label: string;
  readonly pfad: string;
  readonly recht?: string;
}

/** A1: Reifegrad des Moduls für den Katalog. */
export type ModulStatus = "live" | "in-arbeit" | "geplant";

/** A1: Ressourcenbedarf. Alle Werte dürfen null sein = noch nicht gemessen. */
export interface ModulBedarf {
  readonly ramMb: number | null;
  readonly cpuKerne: number | null;
  readonly diskMb: number | null;
  readonly gpu: boolean | null;
  /** YYYY-MM-DD */
  readonly gemessenAm: string | null;
  readonly messMaschine: string | null;
  /** A7: Ollama-Modelle des Moduls, getrennt gemessen (`npm run messen:modelle`). Null = noch nicht gemessen. */
  readonly modelle?: readonly ModellBedarf[];
}

/** A7: Bedarf eines Ollama-Modells. */
export interface ModellBedarf {
  readonly modell: string;
  readonly ramMb: number | null;
  readonly vramMb: number | null;
  /** YYYY-MM-DD */
  readonly gemessenAm: string | null;
  readonly messMaschine: string | null;
}

export interface ModulManifest<S extends ZodType = ZodType> {
  readonly name: string;
  readonly version: string;
  readonly zweck: string;
  /** A1: Pflicht für den Katalog (`npm run katalog`), im Schema optional. */
  readonly status?: ModulStatus;
  /** A1: Pflicht für den Katalog, im Schema optional. */
  readonly bedarf?: ModulBedarf;
  readonly braucht: readonly string[];
  readonly nutzt?: readonly string[];
  readonly config?: S;
  /** k09: Felder von `config` (oberste Ebene), die der Owner zur Laufzeit ändern darf. Alles andere bleibt bei tenant.json. */
  readonly laufzeit?: readonly string[];
  readonly rechte: readonly string[];
  /** Pfade unter /api/<name> oder /<name>. Jede Route mit einem Recht aus `rechte` oder `oeffentlich`. */
  readonly routen: (ctx: ModulKontext<z.output<S>>) => readonly Route<any, any>[];
  /** Ordner mit NNN.sql oder [] für keine Tabellen. */
  readonly migrationen: string | readonly [];
  readonly ui: {
    readonly seiten?: string;
    readonly navigation?: readonly NavigationsEintrag[];
    readonly bloecke?: string;
    readonly layouts?: string;
    readonly admin?: string;
  };
  readonly events?: {
    readonly sendet?: Readonly<Record<string, ZodType>>;
    /** Event-Name → Handler. Muss idempotent sein: Zustellung mindestens einmal. */
    readonly hoert?: Readonly<Record<string, (daten: unknown, ctx: ModulKontext<z.output<S>>) => Promise<void>>>;
  };
  /** Name → Job. Queue heißt `job.<modul>.<name>`. */
  readonly jobs?: Readonly<Record<string, JobDefinition<z.output<S>>>>;
  readonly daten: "keine" | readonly DatenEintrag[];
  readonly export?: (personId: string, ctx: ModulKontext<z.output<S>>) => Promise<unknown>;
  readonly loeschen?: (personId: string, ctx: ModulKontext<z.output<S>>) => Promise<void>;
  readonly smoke: (ctx: ModulKontext<z.output<S>>) => Promise<void>;
  /** Namen von Umgebungsvariablen, z. B. STRIPE_SECRET_KEY. Fehlt eine, startet der Kernel nicht. */
  readonly secrets?: readonly string[];
  /** k10: Vorlage → zod-Schema der Daten + Inhalt. Gerendert erst beim Versand (im Kernel-Prozess). */
  readonly mails?: Readonly<Record<string, MailVorlage<z.output<S>>>>;
  /** k12: Sprache → Schlüssel → Text, z. B. { de: { danke: "Danke, {name}!" } }. Global `<name>.<schluessel>`. */
  readonly texte?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** AP: Name (a-z, 0-9, _) → Port. Sichtbar für Module, die dieses Modul in `braucht` oder `nutzt` haben. */
  readonly ports?: Readonly<Record<string, PortDefinition<z.output<S>>>>;
}

/** Nur für die Typen: `export default defineModul({...})`. Geprüft wird beim Laden (pruefeManifest). */
export function defineModul<S extends ZodType = z.ZodObject<{}>>(m: ModulManifest<S>): ModulManifest<S> {
  return m;
}

const EVENT = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/;
const RECHT = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/;
const SECRET = /^[A-Z][A-Z0-9_]*$/;
const fn = z.custom<(...a: never[]) => unknown>((v) => typeof v === "function", "muss eine Funktion sein");
const schema = z.custom<ZodType>((v) => v instanceof z.ZodType, "muss ein zod-Schema sein");

const DatenSchema = z.object({
  tabelle: z.string().min(1),
  personenbezug: z.array(z.string().min(1)).min(1),
  zweck: z.string().min(1),
  aufbewahrung: z.union([z.literal("gesetzlich"), z.literal("bis-loeschung"), z.object({ tage: z.number().int().positive() }).strict()]),
}).strict();

export const ModulStatusSchema = z.enum(["live", "in-arbeit", "geplant"]);

const zahl = z.number().nonnegative().nullable();
const datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum als YYYY-MM-DD").nullable();
const ModellBedarfSchema = z.object({
  modell: z.string().min(1),
  ramMb: zahl,
  vramMb: zahl,
  gemessenAm: datum,
  messMaschine: z.string().min(1).nullable(),
}).strict();

export const BedarfSchema = z.object({
  ramMb: zahl,
  cpuKerne: zahl,
  diskMb: zahl,
  gpu: z.boolean().nullable(),
  gemessenAm: datum,
  messMaschine: z.string().min(1).nullable(),
  modelle: z.array(ModellBedarfSchema).optional(),
}).strict();

export const ManifestSchema = z.object({
  name: z.string().regex(MODULE_NAME),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "semver x.y.z"),
  zweck: z.string().trim().min(1),
  status: ModulStatusSchema.optional(),
  bedarf: BedarfSchema.optional(),
  braucht: z.array(z.string()),
  nutzt: z.array(z.string()).optional(),
  config: schema.optional(),
  laufzeit: z.array(z.string().min(1)).optional(),
  rechte: z.array(z.string().regex(RECHT, "Recht als <modul>.<aktion>")),
  routen: fn,
  migrationen: z.union([z.string().min(1), z.tuple([])]),
  ui: z.object({
    seiten: z.string().optional(),
    navigation: z.array(z.object({ label: z.string().min(1), pfad: z.string().startsWith("/"), recht: z.string().optional() }).strict()).optional(),
    bloecke: z.string().optional(),
    layouts: z.string().optional(),
    admin: z.string().optional(),
  }).strict(),
  events: z.object({
    sendet: z.record(z.string().regex(EVENT, "Event als <modul>.<ereignis>"), schema).optional(),
    hoert: z.record(z.string().regex(EVENT, "Event als <modul>.<ereignis>"), fn).optional(),
  }).strict().optional(),
  jobs: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/, "Jobname a-z 0-9 -"), z.object({
    handler: fn,
    cron: z.string().regex(/^\S+( \S+){4,5}$/, "Cron mit 5 oder 6 Feldern").optional(),
    policy: z.enum(["standard", "short", "singleton", "stately"]).optional(),
    versuche: z.number().int().min(0).max(20).optional(),
  }).strict()).optional(),
  daten: z.union([z.literal("keine"), z.array(DatenSchema).min(1)]),
  export: fn.optional(),
  loeschen: fn.optional(),
  smoke: fn,
  secrets: z.array(z.string().regex(SECRET, "Secret in GROSSBUCHSTABEN_MIT_UNTERSTRICH")).optional(),
  texte: TexteSchema.optional(),
  ports: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/, "Port a-z 0-9 _"), z.object({ ein: schema, aus: schema, fn }).strict()).optional(),
  mails: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/, "Vorlage a-z 0-9 -"), z.object({ daten: schema, erstelle: fn, sensibel: z.boolean().optional() }).strict()).optional(),
}).strict().superRefine((m, ctx) => {
  const eigen = (x: string) => x.startsWith(m.name + ".");
  m.rechte.forEach((r, i) => { if (!eigen(r)) ctx.addIssue({ code: "custom", path: ["rechte", i], message: `Recht '${r}' muss mit '${m.name}.' beginnen` }); });
  for (const e of Object.keys(m.events?.sendet ?? {})) {
    if (!eigen(e)) ctx.addIssue({ code: "custom", path: ["events", "sendet", e], message: `Event '${e}' muss mit '${m.name}.' beginnen` });
  }
  for (const [i, n] of (m.ui.navigation ?? []).entries()) {
    if (n.recht !== undefined && !m.rechte.includes(n.recht)) ctx.addIssue({ code: "custom", path: ["ui", "navigation", i, "recht"], message: `Recht '${n.recht}' steht nicht in rechte` });
  }
  if (m.laufzeit?.length) {
    const form = m.config instanceof z.ZodObject ? (m.config.shape as Record<string, unknown>) : undefined;
    if (!form) ctx.addIssue({ code: "custom", path: ["laufzeit"], message: "laufzeit braucht ein config-Schema z.object({...})" });
    else for (const [i, f] of m.laufzeit.entries()) {
      if (!Object.hasOwn(form, f)) ctx.addIssue({ code: "custom", path: ["laufzeit", i], message: `Feld '${f}' steht nicht in config` });
    }
  }
  if (m.daten !== "keine") {
    if (!m.export) ctx.addIssue({ code: "custom", path: ["export"], message: "Pflicht, weil das Modul Personendaten speichert (Art. 15)" });
    if (!m.loeschen) ctx.addIssue({ code: "custom", path: ["loeschen"], message: "Pflicht, weil das Modul Personendaten speichert (Art. 17)" });
  }
});

/** Liefert alle Fehler als lesbare Zeilen, leer = gültig. */
export function pruefeManifest(m: unknown): string[] {
  const r = ManifestSchema.safeParse(m);
  if (r.success) return [];
  return r.error.issues.map((i) => `${i.path.join(".") || "(manifest)"}: ${i.message}`);
}
