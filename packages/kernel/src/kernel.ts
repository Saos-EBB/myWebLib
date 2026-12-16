import { readFile, writeFile } from "node:fs/promises";
import { z, type ZodType } from "zod";
import { jsonLog, type Log } from "./http/host";
import { Router, type Route } from "./http/router";
import { ModuleDb } from "./db/module-db";
import { migrate } from "./db/migrator";
import { resolve, type Resolved } from "./loader";
import { pruefeManifest, type ModulKontext, type ModulManifest } from "./manifest";
import { ablaufplanRoute, erstelleAblaufplan, type Ablaufplan } from "./ablaufplan";
import { pruefeLayout, uiRoute } from "./ui";
import { audit, erstelleEvents, erstelleJobs, starteQueue, type Queue } from "./queue";
import type { IncomingMessage } from "node:http";
import type { Nutzer } from "./http/host";
import { authentifiziere, KONTO, kontoModul, passwortStimmt, type KontoConfig } from "./konto";
import { dsgvoModul } from "./dsgvo";
import { Pool } from "pg";
import { auditRoute } from "./audit";
import { EinstellungsSpeicher } from "./einstellungen";
import { erstelleVerzeichnis, verzeichnisRoute, type Verarbeitungsverzeichnis } from "./dsgvo/verzeichnis";
import { Altcha } from "./http/formularschutz";
import { Echtzeit, erstelleEchtzeit } from "./echtzeit";
import { mailFarben } from "./mail-layout";
import { erstelleMail, starteMailVersand, transportAusUmgebung, type MailTransport, type MailVerteiler } from "./mail";
import { baueTexte, formatiere, SPRACHE, TexteSchema, texteRoute, type TexteErgebnis } from "./texte";
import { baueTheme, kontrastWarnungen, themeRoute, ThemeSchema, type ThemeErgebnis } from "./theme";
import { fuellePorts, type PortAufruf } from "./ports";
import { fuehreSmokeAus, smokeRoute, type SmokeBericht } from "./smoke";

/**
 * Start: Manifeste + tenant.json → geprüfte, sortierte Module mit Kontext und ein Router (Handoff k02).
 * Was in keinem der beiden steht, gibt es für den Kernel nicht (Chat Nachr. 33).
 */

/** Nur `module` ist Pflicht; andere Felder (slug, theme …) gehören anderen Teilen des Kernels. */
export const TenantSchema = z.looseObject({
  module: z.record(z.string(), z.unknown()),
  /** k12: erste = Grundsprache. Standard ["de"]. */
  sprachen: z.array(z.string().regex(SPRACHE, "Sprache als zwei Kleinbuchstaben")).min(1).refine((a) => new Set(a).size === a.length, "Sprache doppelt").optional(),
  /** k10: Absender in Mails (Kopf und Fußzeile). Ohne: slug als Name. */
  marke: z.object({ name: z.string().min(1).max(100), rechtlicherName: z.string().max(200).optional(), adresse: z.string().max(300).optional(), email: z.email().optional() }).strict().optional(),
  /** k12: Sprache → "<modul>.<schluessel>" → Text. */
  texte: TexteSchema.optional(),
});
export type Tenant = z.infer<typeof TenantSchema>;

export class KernelStartFehler extends Error {
  override name = "KernelStartFehler";
  constructor(readonly fehler: readonly string[]) {
    super(`Kernel startet nicht:\n- ${fehler.join("\n- ")}`);
  }
}

export interface GeladenesModul {
  readonly manifest: ModulManifest;
  readonly kontext: ModulKontext;
  /** Aktive Module, auf die es wartet (für den Ablaufplan). */
  readonly nach: readonly string[];
  /** Eingehängte Routen (für den Ablaufplan). */
  readonly routen: readonly Route<any, any>[];
}

export interface Kernel {
  /** In Startreihenfolge. */
  readonly module: readonly GeladenesModul[];
  readonly router: Router;
  /** Alle Rechte der aktiven Module. */
  readonly rechte: ReadonlySet<string>;
  /** Nur mit db. */
  readonly queue: Queue | undefined;
  /** k03: aus den geladenen Modulen erzeugt, auch unter GET /api/kernel/ablaufplan (Recht kernel.admin). */
  readonly ablaufplan: Ablaufplan;
  /** k06: Art. 30 aus den daten-Blöcken, auch unter GET /api/kernel/verarbeitungsverzeichnis (Recht kernel.admin). */
  readonly verarbeitungsverzeichnis: Verarbeitungsverzeichnis;
  /** Für erstelleHost: Session-Cookie → Nutzer (k05). */
  authentifiziere(req: IncomingMessage): Promise<Nutzer | null>;
  /** k13: aus KERNEL_ALTCHA_SCHLUESSEL, für erstelleHost({ altcha }). Aufgabe unter GET /api/kernel/altcha. */
  readonly altcha: Altcha | undefined;
  /** k12: Tokens aus tenant.json als CSS, auch unter GET /api/kernel/theme.css. */
  readonly theme: ThemeErgebnis;
  /** k12: Wörterbücher je Sprache, auch unter GET /api/kernel/texte/:sprache. */
  readonly texte: TexteErgebnis;
  /** k10: Transport und Versand (Versand nur mit db und Queue). */
  /** k08: SSE-Kanal GET /api/kernel/echtzeit, Senden auch ohne Modul (z. B. Kernel-Alarme). */
  readonly echtzeit: Echtzeit;
  readonly mail: { readonly transport: MailTransport; readonly versand: MailVerteiler | undefined };
  /** k14: smoke() aller Module in Startreihenfolge, auch unter POST /api/kernel/smoke (Recht kernel.admin). */
  smoke(timeoutMs?: number): Promise<SmokeBericht>;
  stoppen(): Promise<void>;
}

export interface LadeOptionen {
  readonly manifeste: readonly ModulManifest<any>[];
  readonly tenant: unknown;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Ohne db: kein Migrieren, ctx.db bleibt leer (Tests, Ablaufplan ohne DB). */
  readonly db?: {
    readonly migratorUrl: string;
    /** Basis-URL ohne Benutzer; jedes Modul verbindet sich als eigene Rolle. */
    readonly modulUrl: string;
    readonly moduleSecret: string;
    /** Als mylib_kernel: Queue, Cron, Outbox. */
    readonly kernelUrl: string;
  };
  readonly zeitzone?: string;
  /** false: keine Queue, keine Worker, kein Cron (z. B. Smoke-CLI neben dem laufenden Stack). Standard true. */
  readonly queue?: boolean;
  /** k10: Standard aus der Umgebung (KERNEL_SMTP_HOST → SMTP, sonst Trockenlauf; im Test-Runner immer Trockenlauf). Mit `queue: false` startet der Versand nur, wenn der Transport hier übergeben wird. */
  readonly mailTransport?: MailTransport;
  /** Schreibt den Ablaufplan als Markdown hierhin (z. B. ins Log-Verzeichnis). */
  readonly ablaufplanDatei?: string;
  readonly log?: Log;
}

export async function leseTenant(pfad: string): Promise<unknown> {
  return JSON.parse(await readFile(pfad, "utf8"));
}

function zodZeilen(prefix: string, e: z.ZodError): string[] {
  return e.issues.map((i) => `${prefix}${i.path.length ? i.path.join(".") + ": " : ""}${i.message}`);
}

export async function ladeKernel(opt: LadeOptionen): Promise<Kernel> {
  const log = opt.log ?? jsonLog;
  const env = opt.env ?? process.env;
  const fehler: string[] = [];

  // 1. Manifeste
  // Gehören zum Kernel: immer aktiv, starten zuerst, ihr Name ist für Module gesperrt. Config optional in tenant.json.
  let rechte: ReadonlySet<string> = new Set();
  const KERNEL_MODULE: readonly ModulManifest<any>[] = [kontoModul({ env, alleRechte: () => rechte }), dsgvoModul({
    module: () => geladen,
    passwortOk: (id, pw) => passwortStimmt(geladen.find((g) => g.manifest.name === KONTO)!.kontext as ModulKontext<KontoConfig>, id, pw),
  })];
  const kernelNamen = new Set(KERNEL_MODULE.map((m) => m.name));
  for (const m of opt.manifeste) {
    const name = (m as { name?: unknown }).name;
    if (typeof name === "string" && kernelNamen.has(name)) fehler.push(`Modul '${name}': Name gehört zum Kernel`);
    for (const z of pruefeManifest(m)) fehler.push(`Modul '${(m as { name?: unknown }).name ?? "?"}': ${z}`);
  }
  // 2. tenant.json
  const t = TenantSchema.safeParse(opt.tenant);
  if (!t.success) fehler.push(...zodZeilen("tenant.json: ", t.error));
  // k12: theme ist optional, Tippfehler in Token-Namen fallen hier auf.
  const th = ThemeSchema.optional().safeParse(t.success ? t.data.theme : undefined);
  if (!th.success) fehler.push(...zodZeilen("tenant.json theme.", th.error));
  if (fehler.length) throw new KernelStartFehler(fehler);
  const tenant = t.data!;
  const theme = baueTheme(th.data);
  // k12: zu wenig Kontrast ist eine Warnung, kein Startfehler (Mandant soll trotzdem online gehen).
  for (const w of kontrastWarnungen(theme)) log("warn", "Kontrast zu schwach", { theme: w });

  // 3. Reihenfolge (wirft bei unbekanntem, fehlendem braucht, Zyklus)
  // Kernel-Module sind immer aktiv und stehen vorne; Module dürfen sie trotzdem in braucht nennen.
  let reihenfolge: Resolved<ModulManifest>[];
  try {
    const aktiv = [...new Set([...kernelNamen, ...Object.keys(tenant.module)])];
    const sortiert = resolve(aktiv, [...KERNEL_MODULE, ...opt.manifeste] as ModulManifest[]);
    reihenfolge = [
      ...KERNEL_MODULE.map((k) => sortiert.find((r) => r.module.name === k.name)!),
      ...sortiert.filter((r) => !kernelNamen.has(r.module.name)),
    ];
  } catch (e) {
    throw new KernelStartFehler([(e as Error).message]);
  }

  // 4. Config und Secrets je aktivem Modul. Alle Fehler sammeln, nicht beim ersten abbrechen.
  const configs = new Map<string, unknown>();
  const secrets = new Map<string, Record<string, string>>();
  for (const { module: m } of reihenfolge) {
    const roh = tenant.module[m.name] ?? {};
    const s: ZodType = m.config ?? z.object({}).strict();
    const r = s.safeParse(roh);
    if (r.success) configs.set(m.name, r.data);
    else fehler.push(...zodZeilen(`tenant.json module.${m.name}: `, r.error));
    const werte: Record<string, string> = {};
    for (const name of m.secrets ?? []) {
      const v = env[name];
      if (v === undefined || v === "") fehler.push(`Modul '${m.name}': Secret ${name} fehlt in der Umgebung`);
      else werte[name] = v;
    }
    secrets.set(m.name, werte);
  }
  if (fehler.length) throw new KernelStartFehler(fehler);

  // 4b. Texte (k12): fehlender Schlüssel oder falscher Platzhalter → Start bricht ab.
  const texte = baueTexte(reihenfolge.map(({ module: m }) => m), tenant.texte ?? {}, tenant.sprachen ?? ["de"]);
  fehler.push(...texte.fehler);
  if (fehler.length) throw new KernelStartFehler(fehler);

  // 5. Migrationen in Startreihenfolge
  if (opt.db) {
    await migrate({
      url: opt.db.migratorUrl,
      moduleSecret: opt.db.moduleSecret,
      modules: reihenfolge.map(({ module: m }) => ({ name: m.name, migrations: typeof m.migrationen === "string" ? m.migrationen : undefined })),
      log: (zeile) => log("info", zeile),
    });
  }

  // 6. Kontext und Routen
  const router = new Router();
  const geladen: GeladenesModul[] = [];
  const pools: ModuleDb[] = [];
  // k07/2: liest kernel.audit als mylib_kernel (nur SELECT).
  const kernelPool = opt.db ? new Pool({ connectionString: opt.db.kernelUrl, max: 2 }) : undefined;
  const einstellungen = new EinstellungsSpeicher(kernelPool, log);
  let queue: Queue | undefined;
  let mailVersand: MailVerteiler | undefined;
  const mailTransport = opt.mailTransport ?? transportAusUmgebung(env, log);
  // k08: Sitzung wird beim Verbinden und bei jedem Herzschlag über Konto geprüft (Konto lädt als erstes Modul).
  const echtzeit = new Echtzeit({
    authentifiziere: (req) => authentifiziere(geladen.find((g) => g.manifest.name === KONTO)!.kontext as ModulKontext<KontoConfig>, req, rechte),
    log,
  });
  const mailAussehen = {
    marke: tenant.marke ?? { name: typeof tenant.slug === "string" ? tenant.slug : "" },
    farben: mailFarben(theme.hell), sprache: texte.sprachen[0]!,
  };
  const portsJeModul = new Map<string, Record<string, Record<string, PortAufruf>>>();
  let ablaufplan: Ablaufplan | undefined;
  let verzeichnis: Verarbeitungsverzeichnis | undefined;
  let altcha: Altcha | undefined;
  try {
    // AP: Ports schon vor routen() verdrahten; der Kontext des Anbieters wird erst beim Aufruf aufgelöst.
    const aktivMap = new Map(reihenfolge.map((r) => [r.module.name, r.module]));
    for (const { module: m } of reihenfolge) {
      const ports: Record<string, Record<string, PortAufruf>> = {};
      portsJeModul.set(m.name, ports);
      fuellePorts(ports, m, aktivMap, (n) => geladen.find((x) => x.manifest.name === n)!.kontext);
    }
    for (const { module: m, after } of reihenfolge) {
      const db = opt.db ? new ModuleDb({ url: opt.db.modulUrl, module: m.name, moduleSecret: opt.db.moduleSecret }) : undefined;
      if (db) pools.push(db);
      const modulLog: Log = (stufe, nachricht, daten) => log(stufe, nachricht, { modul: m.name, ...daten });
      einstellungen.anmelden(m, (tenant.module[m.name] ?? {}) as Record<string, unknown>, configs.get(m.name));
      const kontext: ModulKontext = {
        name: m.name, ports: portsJeModul.get(m.name)!, config: configs.get(m.name), db, secrets: secrets.get(m.name)!, log: modulLog,
        events: erstelleEvents(m), mail: erstelleMail(m, mailAussehen), echtzeit: erstelleEchtzeit(m, echtzeit), jobs: erstelleJobs(m, () => queue?.boss), audit,
        theme: Object.freeze({ hell: theme.hell, dunkel: theme.dunkel }),
        einstellungen: einstellungen.fuer(m.name, configs.get(m.name)),
        text: (k, werte, sprache = texte.sprachen[0]!) => {
          const v = texte.woerterbuecher[sprache]?.[`${m.name}.${k}`];
          if (v === undefined) throw new Error(`Modul '${m.name}': Text '${k}' in Sprache '${sprache}' gibt es nicht`);
          return formatiere(v, werte);
        },
      };
      const routen = m.routen(kontext);
      for (const route of routen) {
        const p = route.pfad;
        if (!(p === `/api/${m.name}` || p.startsWith(`/api/${m.name}/`) || p === `/${m.name}` || p.startsWith(`/${m.name}/`))) {
          fehler.push(`Modul '${m.name}': Route ${route.methode} ${p} liegt nicht unter /api/${m.name} oder /${m.name}`);
          continue;
        }
        if (route.recht !== undefined && !m.rechte.includes(route.recht)) {
          fehler.push(`Modul '${m.name}': Route ${route.methode} ${p} nutzt Recht '${route.recht}', das nicht in rechte steht`);
          continue;
        }
        try {
          router.add(route);
        } catch (e) {
          fehler.push(`Modul '${m.name}': ${(e as Error).message}`);
        }
      }
      geladen.push({ manifest: m, kontext, nach: after, routen });
    }
    // f02: tenant.json `layout` muss zu einem aktiven Modul mit ui.layouts gehören.
    fehler.push(...pruefeLayout(tenant.layout, geladen.map((g) => g.manifest)));
    if (fehler.length) throw new KernelStartFehler(fehler);
    // 7. Ablaufplan (k03)
    const slug = typeof tenant.slug === "string" ? tenant.slug : undefined;
    ablaufplan = erstelleAblaufplan(geladen, slug ? `Ablaufplan ${slug}` : "Ablaufplan");
    router.add(ablaufplanRoute(ablaufplan));
    // k06: Verarbeitungsverzeichnis aus den daten-Blöcken
    verzeichnis = erstelleVerzeichnis(geladen);
    router.add(verzeichnisRoute(verzeichnis));
    if (kernelPool) router.add(auditRoute(kernelPool));
    for (const r of einstellungen.routen()) router.add(r);
    // f01: aktive Module und Navigation fürs Frontend
    router.add(uiRoute(geladen.map((g) => g.manifest), typeof tenant.layout === "string" ? tenant.layout : undefined,
      (geladen.find((g) => g.manifest.name === KONTO)!.kontext as ModulKontext<KontoConfig>).config.registrierung));
    router.add(smokeRoute(() => fuehreSmokeAus(geladen)));
    router.add(themeRoute(theme));
    router.add(texteRoute(texte));
    router.add(echtzeit.route());
    // k13: Altcha nur mit Schlüssel; eine Route mit altcha ohne Schlüssel startet nicht.
    const altchaSchluessel = env.KERNEL_ALTCHA_SCHLUESSEL;
    if (altchaSchluessel) {
      if (altchaSchluessel.length < 32) throw new KernelStartFehler(["KERNEL_ALTCHA_SCHLUESSEL braucht mindestens 32 Zeichen"]);
      altcha = new Altcha({ schluessel: altchaSchluessel });
      const a = altcha;
      router.add({ methode: "GET", pfad: "/api/kernel/altcha", oeffentlich: true, rate: { max: 30, fensterSek: 60 }, handler: () => a.aufgabe() });
    } else {
      const mit = router.routen.filter((r) => r.altcha).map((r) => `${r.methode} ${r.pfad}`);
      if (mit.length) throw new KernelStartFehler([`KERNEL_ALTCHA_SCHLUESSEL fehlt, gebraucht von ${mit.join(", ")}`]);
    }
    if (opt.ablaufplanDatei) await writeFile(opt.ablaufplanDatei, ablaufplan.markdown);
    // 8. Queue, Cron, Event-Verteiler (k04)
    if (opt.db && opt.queue !== false) queue = await starteQueue({ kernelUrl: opt.db.kernelUrl, module: geladen, log, zeitzone: opt.zeitzone });
    // 9. Mail-Versand (k10), wie die Queue nicht in der Smoke-CLI. Wer den Transport selbst übergibt (Tests), will ihn auch ohne Queue (und ohne Cron).
    if (opt.db && (opt.queue !== false || opt.mailTransport)) mailVersand = await starteMailVersand({ kernelUrl: opt.db.kernelUrl, module: geladen, transport: mailTransport, log });
  } catch (e) {
    await mailVersand?.stoppen().catch(() => {});
    await queue?.stoppen().catch(() => {});
    await Promise.all(pools.map((p) => p.end()));
    await kernelPool?.end();
    throw e;
  }

  const kontoKontext = geladen.find((g) => g.manifest.name === KONTO)!.kontext as ModulKontext<KontoConfig>;
  rechte = new Set(["kernel.admin", ...geladen.flatMap((g) => g.manifest.rechte)]);
  log("info", "Kernel geladen", { module: geladen.map((g) => g.manifest.name) });
  return {
    module: geladen,
    router,
    rechte,
    queue,
    ablaufplan: ablaufplan!,
    verarbeitungsverzeichnis: verzeichnis!,
    altcha,
    theme,
    mail: { transport: mailTransport, versand: mailVersand },
    texte,
    echtzeit,
    authentifiziere: (req) => authentifiziere(kontoKontext, req, rechte),
    smoke: (timeoutMs) => fuehreSmokeAus(geladen, timeoutMs),
    async stoppen() {
      await mailVersand?.stoppen();
      await queue?.stoppen();
      await Promise.all(pools.map((p) => p.end()));
      await kernelPool?.end();
    },
  };
}
