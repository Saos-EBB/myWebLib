import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Resend } from "resend";
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

export interface Mail { to: string; subject: string; html: string; text: string; replyTo?: string }
export interface Mailer { readonly kind: "resend" | "smtp" | "log"; send(m: Mail): Promise<void> }

// Resend wirft nicht, sondern liefert { error }
export class ResendMailer implements Mailer {
  readonly kind = "resend" as const;
  private readonly resend: Resend;
  constructor(apiKey: string, private readonly from: string, private readonly defaultReplyTo: string) {
    if (!from) throw new Error("MAIL_FROM fehlt");
    this.resend = new Resend(apiKey);
  }
  async send(m: Mail) {
    const { error } = await this.resend.emails.send({ from: this.from, to: m.to, subject: m.subject, html: m.html, text: m.text, replyTo: m.replyTo ?? this.defaultReplyTo });
    if (error) throw new Error(`Resend: ${error.message}`);
  }
}

export interface SmtpConfig { host: string; port: number; user?: string; pass?: string }

// Ohne TLS nur lokal (Mailpit im Dev-Stack): sonst gehen Login und Mails im Klartext übers Netz.
const LOCAL_HOSTS = new Set(["mailpit", "localhost", "127.0.0.1", "::1"]);

// Port 465 = TLS ab dem ersten Byte, sonst STARTTLS (587), außer lokal Pflicht.
export function smtpOptions(c: SmtpConfig): SMTPTransport.Options {
  const local = LOCAL_HOSTS.has(c.host);
  return {
    host: c.host,
    port: c.port,
    secure: c.port === 465,
    requireTLS: !local && c.port !== 465,
    ignoreTLS: local,
    auth: c.user ? { user: c.user, pass: c.pass ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  };
}

// SMTP über nodemailer (Postfach der Kundendomain, lokal Mailpit). Fehler werfen.
export class SmtpMailer implements Mailer {
  readonly kind = "smtp" as const;
  private readonly transport: Transporter;
  constructor(cfg: SmtpConfig, private readonly from: string, private readonly defaultReplyTo: string, transport?: Transporter) {
    if (!from) throw new Error("MAIL_FROM fehlt");
    this.transport = transport ?? nodemailer.createTransport(smtpOptions(cfg));
  }
  async send(m: Mail) {
    await this.transport.sendMail({ from: this.from, to: m.to, subject: m.subject, html: m.html, text: m.text, replyTo: m.replyTo ?? this.defaultReplyTo });
  }
}

// Ohne SMTP_HOST und API-Key: nichts verschicken, nur loggen. Mit previewDir liegt jede Mail als HTML zum Ansehen da.
export class LogMailer implements Mailer {
  readonly kind = "log" as const;
  readonly sent: Mail[] = [];
  constructor(private readonly log: (line: string) => void, private readonly previewDir?: string) {}
  async send(m: Mail) {
    this.sent.push(m);
    this.log(`[Mail, nicht gesendet] an ${m.to}: ${m.subject}`);
    if (!this.previewDir) return;
    await mkdir(this.previewDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const slug = m.subject.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
    await writeFile(join(this.previewDir, `${stamp}_${slug}.html`), `<!-- an: ${m.to.replace(/--/g, "")} -->\n${m.html}`);
  }
}
