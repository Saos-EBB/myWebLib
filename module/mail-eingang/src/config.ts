import { z } from "zod";

/**
 * Config des Moduls mail-eingang (tenant.module["mail-eingang"]). Zugangsdaten stehen nicht hier, sondern in den Secrets
 * MAIL_EINGANG_IMAP_USER / MAIL_EINGANG_IMAP_PASS. Saos-Wert bleibt null: `aufbewahrungTage` (Frist für Mails und Entwürfe).
 */
const LOKAL = new Set(["localhost", "127.0.0.1", "::1"]);

const Imap = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(993),
  ordner: z.string().min(1).max(200).default("INBOX"),
  /** Ohne TLS gehen Login und Mails im Klartext übers Netz: nur für einen lokalen Server (Test, Mailpit-artig). */
  tls: z.boolean().default(true),
}).strict().refine((i) => i.tls || LOKAL.has(i.host), { message: "tls: false nur für localhost", path: ["tls"] });

export const MailEingangConfig = z.object({
  imap: Imap,
  /** true: der Entwurf geht ohne Freigabe in die Outbox (schickt Modelltexte ungeprüft an Dritte). Standard laut Spec: false. */
  auto_send: z.boolean().default(false),
  /** Frist in Tagen für Mails (samt Entwurf). `null` = kein automatisches Löschen; die Frist legt Saos fest. */
  aufbewahrungTage: z.number().int().positive().max(3650).nullable().default(null),
  /** Technisch: höchstens so viele neue Mails je Abholung (und je Einstufungslauf), der Rest kommt beim nächsten Lauf. */
  proLauf: z.number().int().min(1).max(500).default(50),
}).strict();
export type MailEingangConfig = z.output<typeof MailEingangConfig>;
