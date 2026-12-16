import { ImapFlow, type FetchMessageObject, type MessageStructureObject } from "imapflow";

/**
 * Postfach nur lesend. Herkunft der Idee: Reusable backend/mail-dokumente/imap-postfach-nur-lesend (neu geschrieben
 * auf imapflow 2.15.0, MIT; dessen Abhängigkeit @zone-eu/mailsplit ist "MIT OR EUPL-1.1+", gewählt wird MIT).
 *
 * Nur lesend heißt: Ordner per EXAMINE (`readOnly: true`), nie \Seen setzen, nie löschen, verschieben oder anhängen.
 * Der Adapter ruft darum nur connect, mailboxOpen, search, fetch, download und logout auf (Test prüft das).
 */
export interface RohMail {
  readonly uid: number;
  readonly messageId: string | null;
  readonly von: string;
  readonly antwortAn: string | null;
  readonly betreff: string;
  readonly datum: Date;
  /** Nur der text/plain-Teil, auf MAX_BYTES begrenzt. `null` = keiner da (HTML-only wird nicht umgewandelt). */
  readonly text: string | null;
  /** RFC 3834: Auto-Submitted ≠ no, Precedence bulk/list/junk oder List-Id. */
  readonly autoAntwort: boolean;
}

export interface OffenesPostfach {
  readonly uidValidity: string;
  /** Neue Mails mit UID > `abUid`, aufsteigend, höchstens `max`. */
  neue(abUid: number, max: number): AsyncIterable<RohMail>;
  schliesse(): Promise<void>;
}

export interface Postfach {
  oeffne(): Promise<OffenesPostfach>;
}

export interface ImapZugang {
  readonly host: string;
  readonly port: number;
  readonly ordner: string;
  readonly tls: boolean;
  readonly user: string;
  readonly pass: string;
}

const MAX_BYTES = 100_000;
/** Teil der imapflow-Verbindung, den der Adapter braucht (im Test durch einen aufzeichnenden Ersatz ersetzt). */
export type ImapClient = Pick<ImapFlow, "connect" | "mailboxOpen" | "search" | "fetch" | "download" | "logout" | "close" | "mailbox">;
export type ImapFabrik = (z: ImapZugang) => ImapClient;

const echt: ImapFabrik = (z) => new ImapFlow({
  host: z.host, port: z.port, secure: z.tls, auth: { user: z.user, pass: z.pass },
  // Keine Personendaten ins Log: imapflow loggt sonst Befehle und Antworten.
  logger: false, disableAutoIdle: true,
});

/** Erster text/plain-Teil, der kein Anhang ist (Tiefensuche). Einteilige Mail: Teil "1". */
export function textTeil(s: MessageStructureObject | undefined): string | null {
  if (!s) return null;
  if (!s.childNodes?.length) return s.type.toLowerCase() === "text/plain" && s.disposition?.toLowerCase() !== "attachment" ? (s.part ?? "1") : null;
  for (const k of s.childNodes) {
    const t = textTeil(k);
    if (t) return t;
  }
  return null;
}

/** Liest die drei abgefragten Header (Rohtext) und sagt, ob die Mail eine automatische ist. */
export function istAutoAntwort(rohHeader: Buffer | undefined): boolean {
  if (!rohHeader) return false;
  const h = new Map<string, string>();
  for (const zeile of rohHeader.toString("utf8").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = zeile.indexOf(":");
    if (i > 0) h.set(zeile.slice(0, i).trim().toLowerCase(), zeile.slice(i + 1).trim());
  }
  const auto = h.get("auto-submitted");
  if (auto !== undefined && auto.toLowerCase() !== "no") return true;
  if (/^(bulk|list|junk)\b/i.test(h.get("precedence") ?? "")) return true;
  return h.has("list-id");
}

async function leseText(c: ImapClient, uid: number, teil: string): Promise<string | null> {
  const d = await c.download(String(uid), teil, { uid: true, maxBytes: MAX_BYTES });
  if (!d.content) return null;
  const teile: Buffer[] = [];
  for await (const b of d.content) teile.push(Buffer.from(b as Buffer));
  return Buffer.concat(teile).toString("utf8");
}

async function* neueMails(c: ImapClient, abUid: number, max: number): AsyncGenerator<RohMail> {
  // Erst nur die UIDs holen (billig), dann die ersten `max` abrufen. `n:*` liefert immer mindestens die letzte Mail, darum filtern.
  const gefunden = await c.search({ uid: `${abUid + 1}:*` }, { uid: true });
  const uids = (gefunden || []).filter((u) => u > abUid).sort((a, b) => a - b).slice(0, max);
  if (uids.length === 0) return;
  const sicht = new Map<number, FetchMessageObject>();
  for await (const m of c.fetch(uids.join(","), { uid: true, envelope: true, bodyStructure: true, headers: ["auto-submitted", "precedence", "list-id"] }, { uid: true })) sicht.set(m.uid, m);
  for (const uid of uids) {
    const m = sicht.get(uid);
    if (!m) continue;
    const e = m.envelope;
    const teil = textTeil(m.bodyStructure);
    const datum = e?.date ? new Date(e.date) : m.internalDate ? new Date(m.internalDate) : new Date();
    yield {
      uid,
      messageId: e?.messageId ?? null,
      von: e?.from?.[0]?.address ?? "",
      antwortAn: e?.replyTo?.[0]?.address ?? null,
      betreff: e?.subject ?? "",
      datum: Number.isNaN(datum.getTime()) ? new Date() : datum,
      text: teil ? await leseText(c, uid, teil) : null,
      autoAntwort: istAutoAntwort(m.headers),
    };
  }
}

export class ImapPostfach implements Postfach {
  constructor(private readonly zugang: ImapZugang, private readonly fabrik: ImapFabrik = echt) {}

  async oeffne(): Promise<OffenesPostfach> {
    const c = this.fabrik(this.zugang);
    try {
      await c.connect();
      const box = await c.mailboxOpen(this.zugang.ordner, { readOnly: true });
      return {
        uidValidity: String(box.uidValidity),
        neue: (abUid, max) => neueMails(c, abUid, max),
        schliesse: async () => { try { await c.logout(); } catch { c.close(); } },
      };
    } catch (e) {
      try { c.close(); } catch { /* schon zu */ }
      // Fehlertexte von imapflow können Serverantworten enthalten: nur der Code geht weiter.
      throw new Error(`IMAP nicht erreichbar (${(e as { code?: string }).code ?? "Fehler"})`);
    }
  }
}
