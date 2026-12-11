import { Client, type PoolClient } from "pg";
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { z } from "zod";
import type { Log } from "./http/host";
import { alsText, bausteine, mailLayout, type Bausteine, type LayoutAngaben, type MailFarben, type MailMarke } from "./mail-layout";
import type { ModulKontext, ModulManifest } from "./manifest";

/**
 * Ein Versandweg für alle Module (Handoff k10, Chat Nachr. 41 #11).
 * Modul: ctx.mail.senden(c, vorlage, an, daten, { schluessel }) in seiner Transaktion → kernel.mail_outbox.
 * Kernel (als mylib_kernel): holt wartende Mails, rendert die Vorlage des Moduls, schickt über den Transport.
 * Gleicher Schlüssel pro Modul = höchstens eine Mail (Doppelversand-Sperre). Zustellung mindestens einmal:
 * stürzt der Prozess zwischen SMTP und Commit ab, kann eine Mail doppelt rausgehen.
 */

export interface MailNachricht {
  readonly an: string;
  readonly betreff: string;
  readonly text: string;
  readonly html?: string;
  /** Nur Namen aus MAIL_HEADER, geprüft mit pruefeHeader (beim Versand). */
  readonly header?: Readonly<Record<string, string>>;
  /** Geprüft mit pruefeAnhaenge (beim Versand). */
  readonly anhaenge?: readonly MailAnhang[];
}

export interface MailAnhang {
  /** Dateiname, wie ihn der Empfänger sieht, z. B. `RE-2026-00001.pdf`. */
  readonly name: string;
  /** Nur Typen aus MAIL_ANHANG_TYPEN. */
  readonly typ: string;
  readonly inhalt: Buffer;
}

/** Was eine Vorlage anhängen darf. Keine ausführbaren Typen, kein HTML. */
export const MAIL_ANHANG_TYPEN = ["application/pdf", "text/plain", "text/csv", "text/calendar", "image/png", "image/jpeg"] as const;
/** Höchstens so viele Anhänge und so viele Bytes zusammen (viele Mailserver nehmen um 10–25 MB, Base64 macht ⅓ mehr). */
export const MAIL_ANHANG_MAX = { anzahl: 10, bytes: 10 * 1024 * 1024 } as const;

/**
 * Wirft MailFehler (→ Mail `tot`) bei mehr als MAIL_ANHANG_MAX, fremdem Typ, fehlendem Inhalt oder einem Namen mit
 * Pfad, Steuerzeichen oder Anführungszeichen. Erlaubt: Buchstaben (auch Umlaute), Ziffern, Leerzeichen, `._-()`, mit Endung.
 */
export function pruefeAnhaenge(a: unknown): readonly MailAnhang[] | undefined {
  if (a === undefined) return undefined;
  if (!Array.isArray(a)) throw new MailFehler("anhaenge muss eine Liste sein");
  if (a.length > MAIL_ANHANG_MAX.anzahl) throw new MailFehler(`Höchstens ${MAIL_ANHANG_MAX.anzahl} Anhänge`);
  const typen = new Set<string>(MAIL_ANHANG_TYPEN);
  let summe = 0;
  for (const x of a as MailAnhang[]) {
    if (typeof x !== "object" || x === null) throw new MailFehler("Anhang muss ein Objekt sein");
    if (typeof x.name !== "string" || !/^[\p{L}\p{N} ._()-]{1,100}\.[A-Za-z0-9]{1,8}$/u.test(x.name) || x.name.startsWith(".")) {
      throw new MailFehler(`Anhang-Name '${String(x.name).slice(0, 100)}' ist nicht erlaubt`);
    }
    if (!typen.has(x.typ)) throw new MailFehler(`Anhang-Typ '${String(x.typ).slice(0, 100)}' ist nicht erlaubt (nur ${MAIL_ANHANG_TYPEN.join(", ")})`);
    if (!Buffer.isBuffer(x.inhalt) || x.inhalt.length === 0) throw new MailFehler(`Anhang '${x.name}' hat keinen Inhalt`);
    summe += x.inhalt.length;
  }
  if (summe > MAIL_ANHANG_MAX.bytes) throw new MailFehler(`Anhänge zusammen über ${MAIL_ANHANG_MAX.bytes} Bytes`);
  return a as MailAnhang[];
}

/**
 * Header, die eine Vorlage setzen darf: Abmelden mit einem Klick (RFC 2369, RFC 8058). Alles andere
 * (From, To, Bcc, Reply-To …) setzt nur der Kernel.
 */
export const MAIL_HEADER = ["List-Unsubscribe", "List-Unsubscribe-Post"] as const;

/** Wirft MailFehler bei fremdem Namen, Zeilenumbruch/Steuerzeichen oder über 2000 Zeichen (Header-Injection). */
export function pruefeHeader(h: unknown): Readonly<Record<string, string>> | undefined {
  if (h === undefined) return undefined;
  if (typeof h !== "object" || h === null || Array.isArray(h)) throw new MailFehler("header muss ein Objekt sein");
  const erlaubt = new Set<string>(MAIL_HEADER);
  for (const [name, wert] of Object.entries(h)) {
    if (!erlaubt.has(name)) throw new MailFehler(`Header '${name}' ist nicht erlaubt (nur ${MAIL_HEADER.join(", ")})`);
    if (typeof wert !== "string" || wert.length === 0 || wert.length > 2000) throw new MailFehler(`Header '${name}': Wert fehlt oder ist zu lang`);
    if (/[\x00-\x1f\x7f]/.test(wert)) throw new MailFehler(`Header '${name}': Zeilenumbruch oder Steuerzeichen im Wert`);
  }
  return h as Record<string, string>;
}

export interface MailTransport {
  readonly art: "smtp" | "trockenlauf";
  senden(m: MailNachricht): Promise<void>;
}

/** Verschickt nichts, merkt sich alles. In Dev und Tests der Standard. */
export class Trockenlauf implements MailTransport {
  readonly art = "trockenlauf" as const;
  readonly gesendet: MailNachricht[] = [];
  constructor(private readonly log?: Log) {}
  async senden(m: MailNachricht): Promise<void> {
    this.gesendet.push(m);
    this.log?.("info", "Mail im Trockenlauf, nicht gesendet", { betreff: m.betreff });
  }
}

export interface SmtpConfig { readonly host: string; readonly port: number; readonly user?: string; readonly pass?: string }

// Herkunft: packages/mail/src/mailer.ts. Ohne TLS nur lokal (Mailpit), sonst gehen Login und Mails im Klartext übers Netz.
const LOKAL = new Set(["mailpit", "localhost", "127.0.0.1", "::1"]);
export function smtpOptionen(c: SmtpConfig): SMTPTransport.Options {
  const lokal = LOKAL.has(c.host);
  return {
    host: c.host, port: c.port, secure: c.port === 465, requireTLS: !lokal && c.port !== 465, ignoreTLS: lokal,
    auth: c.user ? { user: c.user, pass: c.pass ?? "" } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  };
}

export class SmtpTransport implements MailTransport {
  readonly art = "smtp" as const;
  readonly #t: Transporter;
  constructor(cfg: SmtpConfig, private readonly von: string, transporter?: Transporter) {
    if (!von) throw new Error("KERNEL_MAIL_VON fehlt");
    this.#t = transporter ?? nodemailer.createTransport(smtpOptionen(cfg));
  }
  async senden(m: MailNachricht): Promise<void> {
    await this.#t.sendMail({ from: this.von, to: m.an, subject: m.betreff, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.header ? { headers: { ...m.header } } : {}),
      ...(m.anhaenge?.length ? { attachments: m.anhaenge.map((x) => ({ filename: x.name, content: x.inhalt, contentType: x.typ })) } : {}) });
  }
}

/**
 * SMTP nur mit KERNEL_SMTP_HOST und nie im Test-Runner (NODE_TEST_CONTEXT): Tests senden nie echt.
 * Lokal: KERNEL_SMTP_HOST=localhost, Port 1025 = Mailpit (myWebLib #43).
 */
export function transportAusUmgebung(env: Readonly<Record<string, string | undefined>>, log?: Log): MailTransport {
  if (!env.KERNEL_SMTP_HOST || env.NODE_TEST_CONTEXT) return new Trockenlauf(log);
  return new SmtpTransport(
    { host: env.KERNEL_SMTP_HOST, port: Number(env.KERNEL_SMTP_PORT ?? 587), user: env.KERNEL_SMTP_USER, pass: env.KERNEL_SMTP_PASS },
    env.KERNEL_MAIL_VON ?? "",
  );
}

export class MailFehler extends Error {
  override name = "MailFehler";
}

export interface MailOptionen {
  /** Gleicher Schlüssel im selben Modul = höchstens eine Mail, z. B. `bestellung-${id}-bestaetigung`. Ohne: jede Mail einzeln. */
  readonly schluessel?: string;
}

export interface MailVersand {
  /** In der Transaktion `c` (ctx.db.tx). false = mit diesem Schlüssel schon eingereiht. */
  senden(c: PoolClient, vorlage: string, an: string, daten: unknown, opt?: MailOptionen): Promise<boolean>;
  /** k10/2: Bausteine für `layout`, escapen selbst. */
  readonly bausteine: Bausteine;
  /** k10/2: Rahmen mit Marke und Farben des Mandanten → { html, text } für `erstelle`. */
  layout(o: LayoutAngaben & { sprache?: string }): { html: string; text: string };
}

export interface MailAussehen {
  readonly marke: MailMarke;
  readonly farben: MailFarben;
  readonly sprache: string;
}

const Adresse = z.email();

/** ctx.mail eines Moduls. Prüft Vorlage, Adresse und Daten vor dem Schreiben. */
export function erstelleMail(m: ModulManifest, aussehen: MailAussehen): MailVersand {
  return {
    bausteine: bausteine(aussehen.farben),
    layout(o) {
      const html = mailLayout(aussehen.marke, aussehen.farben, o.sprache ?? aussehen.sprache, o);
      return { html, text: alsText(html) };
    },
    async senden(c, vorlage, an, daten, opt = {}) {
      const v = m.mails?.[vorlage];
      if (!v) throw new MailFehler(`Modul '${m.name}' hat keine Mail-Vorlage '${vorlage}'`);
      if (!Adresse.safeParse(an).success) throw new MailFehler(`Keine gültige Adresse: ${an}`);
      const geprueft = v.daten.parse(daten);
      const schluessel = opt.schluessel ?? `einmal-${crypto.randomUUID()}`;
      const r = await c.query<{ neu: boolean }>("SELECT kernel.mail_einreihen($1, $2, $3, $4::jsonb) AS neu", [schluessel, vorlage, an, JSON.stringify(geprueft ?? null)]);
      return r.rows[0]!.neu;
    },
  };
}

export interface VersandOptionen {
  readonly kernelUrl: string;
  readonly module: readonly { manifest: ModulManifest; kontext: ModulKontext }[];
  readonly transport: MailTransport;
  readonly log: Log;
  readonly pollMs?: number;
  /** Nach so vielen Fehlversuchen: status 'tot'. */
  readonly versuche?: number;
  /** Gesendete und tote Zeilen (mit Adresse) werden danach gelöscht. */
  readonly aufbewahrenTage?: number;
}

export interface MailVerteiler {
  /** Schickt alles, was fällig ist. Liefert die Zahl gesendeter Mails. */
  versenden(): Promise<number>;
  stoppen(): Promise<void>;
}

export async function starteMailVersand(opt: VersandOptionen): Promise<MailVerteiler> {
  const max = opt.versuche ?? 5;
  const module = new Map(opt.module.map((g) => [g.manifest.name, g]));
  const c = new Client({ connectionString: opt.kernelUrl });
  c.on("error", (e) => opt.log("error", "Mail-Verbindung verloren", { fehler: e.message }));
  await c.connect();
  let laeuft: Promise<number> | undefined;
  let nochmal = false;
  let gestoppt = false;

  async function eine(): Promise<"gesendet" | "fehler" | "leer"> {
    await c.query("BEGIN");
    try {
      const { rows } = await c.query<{ id: string; modul: string; vorlage: string; an: string; daten: unknown; versuche: number }>(
        `SELECT id, modul, vorlage, an, daten, versuche FROM kernel.mail_outbox
          WHERE status = 'wartet' AND naechster <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      const r = rows[0];
      if (!r) { await c.query("COMMIT"); return "leer"; }
      try {
        const g = module.get(r.modul);
        const v = g?.manifest.mails?.[r.vorlage];
        if (!g || !v) throw new MailFehler(`Vorlage ${r.modul}/${r.vorlage} gibt es nicht (Modul aus?)`);
        const { header, anhaenge, ...inhalt } = await v.erstelle(v.daten.parse(r.daten), g.kontext);
        const h = pruefeHeader(header);
        const a = pruefeAnhaenge(anhaenge);
        await opt.transport.senden({ an: r.an, ...inhalt, ...(h ? { header: h } : {}), ...(a?.length ? { anhaenge: a } : {}) });
        await c.query("UPDATE kernel.mail_outbox SET status = 'gesendet', gesendet = now(), versuche = versuche + 1, fehler = NULL, daten = CASE WHEN $2 THEN '{}'::jsonb ELSE daten END WHERE id = $1", [r.id, v.sensibel === true]);
        await c.query("COMMIT");
        return "gesendet";
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const tot = e instanceof MailFehler || r.versuche + 1 >= max;
        await c.query(
          `UPDATE kernel.mail_outbox SET versuche = versuche + 1, fehler = $2, status = CASE WHEN $3 THEN 'tot' ELSE 'wartet' END,
                  daten = CASE WHEN $3 AND $4 THEN '{}'::jsonb ELSE daten END,
                  naechster = now() + make_interval(secs => 10 * power(2, versuche)) WHERE id = $1`, [r.id, msg.slice(0, 500), tot, module.get(r.modul)?.manifest.mails?.[r.vorlage]?.sensibel === true]);
        await c.query("COMMIT");
        opt.log(tot ? "error" : "warn", tot ? "Mail aufgegeben" : "Mail fehlgeschlagen, neuer Versuch später", { id: r.id, modul: r.modul, vorlage: r.vorlage, fehler: msg });
        return "fehler";
      }
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    }
  }

  function versenden(): Promise<number> {
    if (laeuft) { nochmal = true; return laeuft; }
    laeuft = (async () => {
      let n = 0;
      do {
        nochmal = false;
        for (;;) {
          if (gestoppt) break;
          const r = await eine();
          if (r === "leer") break;
          if (r === "gesendet") n++;
        }
      } while (nochmal && !gestoppt);
      await c.query(`DELETE FROM kernel.mail_outbox WHERE status <> 'wartet' AND erstellt < now() - make_interval(days => $1)`, [opt.aufbewahrenTage ?? 30]);
      return n;
    })().finally(() => { laeuft = undefined; });
    return laeuft;
  }
  const anstossen = () => { versenden().catch((e: Error) => opt.log("error", "Mails versenden", { fehler: e.message })); };

  await c.query("LISTEN kernel_mail");
  c.on("notification", anstossen);
  const timer = setInterval(anstossen, opt.pollMs ?? 5_000);
  timer.unref();
  anstossen();
  return {
    versenden,
    async stoppen() {
      gestoppt = true;
      clearInterval(timer);
      await laeuft?.catch(() => 0);
      await c.end().catch(() => {});
    },
  };
}
