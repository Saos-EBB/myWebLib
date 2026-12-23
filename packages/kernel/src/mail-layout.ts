/**
 * Rahmen für alle Mails (Handoff k10 Schritt 2). Herkunft: packages/mail/src/layout.ts (aus früherer Shop (privat) common/mail/mail-layout.ts).
 * Unterschied: Farben kommen aus den Theme-Tokens des Mandanten (k12, hell), Bausteine nehmen nur Text und escapen selbst,
 * damit eine Vorlage kein HTML einschleusen kann. Nur Tabellen und Inline-Styles, immer hell (color-scheme: light).
 */

export interface MailMarke {
  readonly name: string;
  readonly rechtlicherName?: string;
  readonly adresse?: string;
  readonly email?: string;
}

export interface MailFarben { readonly bg: string; readonly karte: string; readonly text: string; readonly leise: string; readonly akzent: string; readonly aufAkzent: string; readonly linie: string }

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** Aus den hellen Tokens. Mail-Programme kennen kein color-mix/var(): Nicht-Hex fällt auf den Standard zurück. */
export function mailFarben(hell: Readonly<Record<string, string>>): MailFarben {
  const f = (k: string, std: string) => (HEX.test(hell[k] ?? "") ? hell[k]! : std);
  return { bg: f("bg", "#f7f7f5"), karte: "#ffffff", text: f("text", "#1a1a1a"), leise: f("text-soft", "#555555"), akzent: f("accent", "#0b5cc7"), aufAkzent: f("on-accent", "#ffffff"), linie: "#e2e2de" };
}

const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Ein fertiges Stück HTML. Nur die Bausteine erzeugen es, darum ist es immer escaped. */
export interface Baustein { readonly html: string }

export interface Bausteine {
  absatz(text: string): Baustein;
  klein(text: string): Baustein;
  /** Nur https:// (und http://localhost für Dev). */
  knopf(href: string, label: string): Baustein;
  /** Zeilen wie „Summe   53,90 €“. */
  fakten(zeilen: readonly (readonly [string, string])[]): Baustein;
}

export function bausteine(c: MailFarben): Bausteine {
  return {
    absatz: (t) => ({ html: `<p style="margin:0 0 14px;font:16px/1.6 ${SANS};color:${c.text}">${esc(t)}</p>` }),
    klein: (t) => ({ html: `<p style="margin:0 0 10px;font:14px/1.6 ${SANS};color:${c.leise}">${esc(t)}</p>` }),
    knopf: (href, label) => {
      if (!/^https:\/\/|^http:\/\/localhost[:/]/.test(href)) throw new Error(`Link in Mail nur mit https: ${href}`);
      return { html: `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:6px;background:${c.akzent}">` +
        `<a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font:600 15px ${SANS};color:${c.aufAkzent};text-decoration:none;border-radius:6px">${esc(label)}</a></td></tr></table>` };
    },
    fakten: (zeilen) => ({ html:
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:6px 0 18px;border-top:1px solid ${c.linie}">` +
      zeilen.map(([k, v]) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${c.linie};font:14px ${SANS};color:${c.leise}">${esc(k)}</td>` +
        `<td align="right" style="padding:10px 0;border-bottom:1px solid ${c.linie};font:600 15px ${SANS};color:${c.text}">${esc(v)}</td></tr>`).join("") +
      `</table>` }),
  };
}

export interface LayoutAngaben {
  readonly titel: string;
  /** Vorschauzeile im Postfach. */
  readonly vorschau: string;
  readonly oberzeile?: string;
  readonly inhalt: readonly Baustein[];
  /** Warum die Person die Mail bekommt (Fußzeile). */
  readonly grund: string;
}

export function mailLayout(marke: MailMarke, c: MailFarben, sprache: string, o: LayoutAngaben): string {
  const fuss = [marke.rechtlicherName ?? marke.name, marke.adresse?.replace(/\n/g, ", "), marke.email].filter(Boolean).map((x) => esc(x!)).join(" · ");
  return `<!doctype html><html lang="${esc(sprache)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${esc(o.titel)}</title></head>
<body style="margin:0;padding:0;background:${c.bg}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.vorschau)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${c.bg}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding:0 8px 18px;font:400 26px ${SERIF};color:${c.text}">${esc(marke.name)}</td></tr>
    <tr><td style="background:${c.karte};border:1px solid ${c.linie};border-radius:12px;padding:32px 30px">
      ${o.oberzeile ? `<p style="margin:0 0 8px;font:600 11px ${SANS};letter-spacing:2.5px;text-transform:uppercase;color:${c.leise}">${esc(o.oberzeile)}</p>` : ""}
      <h1 style="margin:0 0 18px;font:400 28px/1.25 ${SERIF};color:${c.text}">${esc(o.titel)}</h1>
      ${o.inhalt.map((b) => b.html).join("\n      ")}
    </td></tr>
    <tr><td style="padding:20px 8px;font:12px/1.6 ${SANS};color:${c.leise}">
      ${fuss}<br>${esc(o.grund)}
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

/** Textfassung für Mail-Programme ohne HTML und gegen Spamfilter. Herkunft: packages/mail toText. */
export function alsText(html: string): string {
  return html
    .replace(/<title>.*?<\/title>/s, "")
    .replace(/<span style="display:none[^>]*>.*?<\/span>/s, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g, "$2: $1")
    .replace(/<(br|\/p|\/h1|\/tr)[^>]*>/g, "\n")
    .replace(/<\/td><td[^>]*>/g, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/^[ \t]+/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
