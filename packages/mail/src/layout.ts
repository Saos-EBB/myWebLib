// Gemeinsamer Rahmen für alle Mails. Aus früherer Shop (privat) (common/mail/mail-layout.ts), Farben kommen hier aus dem Kunden-Theme.
// Nur Tabellen und Inline-Styles, das können auch alte Outlook-Versionen. Immer hell (color-scheme: light).
export interface MailBrand {
  name: string;
  legalName: string;
  address: string;
  email: string;
  colors: { bg: string; card: string; ink: string; muted: string; accent: string; accentInk: string; line: string };
}

const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function blocks(b: MailBrand) {
  const C = b.colors;
  return {
    p: (html: string) => `<p style="margin:0 0 14px;font:16px/1.6 ${SANS};color:${C.ink}">${html}</p>`,
    small: (html: string) => `<p style="margin:0 0 10px;font:14px/1.6 ${SANS};color:${C.muted}">${html}</p>`,
    button: (href: string, label: string) =>
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:6px;background:${C.accent}">` +
      `<a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font:600 15px ${SANS};color:${C.accentInk};text-decoration:none;border-radius:6px">${esc(label)}</a></td></tr></table>`,
    // Zeilen wie "Summe   53,90 €"
    facts: (rows: [string, string][]) =>
      `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:6px 0 18px;border-top:1px solid ${C.line}">` +
      rows.map(([k, v]) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${C.line};font:14px ${SANS};color:${C.muted}">${esc(k)}</td>` +
        `<td align="right" style="padding:10px 0;border-bottom:1px solid ${C.line};font:600 15px ${SANS};color:${C.ink}">${esc(v)}</td></tr>`).join("") +
      `</table>`,
  };
}

export function layout(b: MailBrand, o: { lang: string; preheader: string; eyebrow?: string; title: string; body: string; reason: string }): string {
  const C = b.colors;
  return `<!doctype html><html lang="${esc(o.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding:0 8px 18px;font:400 26px ${SERIF};color:${C.ink}">${esc(b.name)}</td></tr>
    <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:12px;padding:32px 30px">
      ${o.eyebrow ? `<p style="margin:0 0 8px;font:600 11px ${SANS};letter-spacing:2.5px;text-transform:uppercase;color:${C.muted}">${esc(o.eyebrow)}</p>` : ""}
      <h1 style="margin:0 0 18px;font:400 28px/1.25 ${SERIF};color:${C.ink}">${esc(o.title)}</h1>
      ${o.body}
    </td></tr>
    <tr><td style="padding:20px 8px;font:12px/1.6 ${SANS};color:${C.muted}">
      ${esc(b.legalName)} · ${esc(b.address.replace(/\n/g, ", "))} · ${esc(b.email)}<br>${esc(o.reason)}
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

// Textfassung für Mail-Programme ohne HTML und gegen Spamfilter
export function toText(html: string): string {
  return html
    .replace(/<span style="display:none[^>]*>.*?<\/span>/s, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g, "$2: $1")
    .replace(/<(br|\/p|\/h1|\/tr)[^>]*>/g, "\n")
    .replace(/<\/td><td[^>]*>/g, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
