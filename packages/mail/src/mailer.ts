import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Resend } from "resend";

export interface Mail { to: string; subject: string; html: string; text: string; replyTo?: string }
export interface Mailer { readonly kind: "resend" | "log"; send(m: Mail): Promise<void> }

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

// Ohne API-Key: nichts verschicken, nur loggen. Mit previewDir liegt jede Mail als HTML zum Ansehen da.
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
