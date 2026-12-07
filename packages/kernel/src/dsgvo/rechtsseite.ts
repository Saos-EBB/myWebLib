import type { VerzeichnisEintrag } from "./verzeichnis";

/**
 * Rechtsseiten als fertiges HTML vom Server (Handoff k11 Schritt 2): ohne JS lesbar, eine Sprache pro Seite,
 * andere Sprachen als Links mit hreflang. Inhalt ist eine kleine Markdown-Untermenge, alles wird escapt, es gibt
 * kein rohes HTML. Vorbild: webLab/legal und Reusable mehrsprachige-rechtsseiten (Dokument → Sprache → Text);
 * statt Umschalten per JS hier je Sprache eine eigene URL.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Nur sichere Ziele: https, mailto, tel und Pfade dieser Seite. */
function sichererLink(url: string): boolean {
  return /^(https:\/\/|mailto:|tel:)[^\s"'<>`]+$/i.test(url) || /^\/(?!\/)[^\s"'<>`]*$/.test(url);
}

/** Zeile → HTML: **fett**, [text](url). Escapt zuerst, dann Muster auf dem escapten Text. */
function zeile(s: string): string {
  let h = esc(s);
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (ganz, text: string, url: string) => {
    const roh = url.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return sichererLink(roh) ? `<a href="${url}">${text}</a>` : ganz;
  });
  h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return h;
}

/**
 * Markdown-Untermenge: `#`/`##`/`###` Überschriften (eine Ebene tiefer, die Seite hat schon h1), `- ` Listen,
 * Leerzeile trennt Absätze, Zeilen in einem Absatz werden mit <br> getrennt (Adressen im Impressum).
 */
export function markdownZuHtml(md: string): string {
  const raus: string[] = [];
  let absatz: string[] = [];
  let liste: string[] = [];
  const schliesse = () => {
    if (absatz.length) raus.push(`<p>${absatz.map(zeile).join("<br>")}</p>`);
    if (liste.length) raus.push(`<ul>${liste.map((l) => `<li>${zeile(l)}</li>`).join("")}</ul>`);
    absatz = []; liste = [];
  };
  for (const roh of md.replace(/\r\n?/g, "\n").split("\n")) {
    const z = roh.trimEnd();
    const ue = /^(#{1,3})\s+(.+)$/.exec(z);
    if (ue) { schliesse(); const n = ue[1]!.length + 1; raus.push(`<h${n}>${zeile(ue[2]!)}</h${n}>`); continue; }
    const li = /^[-*]\s+(.+)$/.exec(z);
    if (li) { if (absatz.length) { raus.push(`<p>${absatz.map(zeile).join("<br>")}</p>`); absatz = []; } liste.push(li[1]!); continue; }
    if (z.trim() === "") { schliesse(); continue; }
    if (liste.length) { raus.push(`<ul>${liste.map((l) => `<li>${zeile(l)}</li>`).join("")}</ul>`); liste = []; }
    absatz.push(z.trim());
  }
  schliesse();
  return raus.join("\n");
}

interface Beschriftung {
  sprachen: string; stand: string; gueltigAb: string; verarbeitungen: string; verarbeitungenText: string;
  bereich: string; zweck: string; daten: string; frist: string;
}
/** Feste Beschriftungen der Seite. Andere Sprachen bekommen die englischen (der Rechtstext selbst ist in ihrer Sprache). */
const BESCHRIFTUNG: Record<string, Beschriftung> = {
  de: {
    sprachen: "Sprache", stand: "Fassung", gueltigAb: "gültig ab", verarbeitungen: "Verarbeitungen in dieser Anwendung",
    verarbeitungenText: "Automatisch erzeugt aus dem Verzeichnis der Verarbeitungstätigkeiten (Art. 30 DSGVO) der aktiven Bereiche.",
    bereich: "Bereich", zweck: "Zweck", daten: "Daten", frist: "Speicherdauer",
  },
  en: {
    sprachen: "Language", stand: "Version", gueltigAb: "valid from", verarbeitungen: "Processing in this application",
    verarbeitungenText: "Generated from the record of processing activities (Art. 30 GDPR) of the active areas.",
    bereich: "Area", zweck: "Purpose", daten: "Data", frist: "Retention",
  },
};
const SPRACHNAMEN: Record<string, string> = { de: "Deutsch", en: "English", fr: "Français", it: "Italiano", es: "Español", tr: "Türkçe", hr: "Hrvatski", sl: "Slovenščina", hu: "Magyar", cs: "Čeština", pl: "Polski" };

export interface RechtsseitenDaten {
  readonly art: string;
  readonly version: string;
  readonly sprache: string;
  readonly titel: string;
  readonly inhalt: string;
  readonly gueltigAb: Date;
  /** Alle Sprachen dieser Fassung, für die Umschalt-Links. */
  readonly sprachen: readonly string[];
  /** Nur bei Datenschutz: Auszug aus dem Verarbeitungsverzeichnis. */
  readonly verzeichnis?: readonly VerzeichnisEintrag[];
}

export function rechtsseiteHtml(d: RechtsseitenDaten): string {
  const b = BESCHRIFTUNG[d.sprache] ?? BESCHRIFTUNG.en!;
  const pfad = (s: string) => `/dsgvo/${d.art}?sprache=${s}`;
  const alternativ = d.sprachen.map((s) => `<link rel="alternate" hreflang="${esc(s)}" href="${esc(pfad(s))}">`).join("\n");
  const umschalter = d.sprachen.length > 1
    ? `<nav aria-label="${esc(b.sprachen)}"><ul class="legal-sprachen">${d.sprachen.map((s) => s === d.sprache
      ? `<li><span aria-current="page" lang="${esc(s)}">${esc(SPRACHNAMEN[s] ?? s)}</span></li>`
      : `<li><a href="${esc(pfad(s))}" hreflang="${esc(s)}" lang="${esc(s)}">${esc(SPRACHNAMEN[s] ?? s)}</a></li>`).join("")}</ul></nav>`
    : "";
  const datum = d.gueltigAb.toISOString().slice(0, 10);
  const tabelle = d.verzeichnis?.length
    ? `<section aria-labelledby="verarbeitungen"><h2 id="verarbeitungen">${esc(b.verarbeitungen)}</h2><p>${esc(b.verarbeitungenText)}</p>
<table><thead><tr><th scope="col">${esc(b.bereich)}</th><th scope="col">${esc(b.zweck)}</th><th scope="col">${esc(b.daten)}</th><th scope="col">${esc(b.frist)}</th></tr></thead><tbody>
${d.verzeichnis.map((e) => `<tr><td>${esc(e.modul)}</td><td>${esc(e.zweck)}</td><td>${esc(e.kategorien.join(", "))}</td><td>${esc(e.loeschfrist)}</td></tr>`).join("\n")}
</tbody></table></section>`
    : "";
  return `<!doctype html>
<html lang="${esc(d.sprache)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(d.titel)}</title>
<link rel="stylesheet" href="/api/kernel/theme.css">
<link rel="stylesheet" href="/dsgvo/rechtsseite.css">
${alternativ}
</head>
<body>
<main class="legal">
${umschalter}
<h1>${esc(d.titel)}</h1>
${markdownZuHtml(d.inhalt)}
${tabelle}
<p class="legal-stand"><small>${esc(b.stand)} ${esc(d.version)}, ${esc(b.gueltigAb)} <time datetime="${datum}">${datum}</time></small></p>
</main>
</body>
</html>
`;
}

/** Schlichtes Layout, nur Tokens aus /api/kernel/theme.css (k12). */
export const RECHTSSEITE_CSS = `body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font-body); line-height: 1.6; }
.legal { max-width: 46rem; margin: 0 auto; padding: var(--s5) var(--gutter); }
.legal h1, .legal h2, .legal h3 { font-family: var(--font-display, var(--font-body)); line-height: 1.25; }
.legal a { color: var(--accent); }
.legal-sprachen { list-style: none; display: flex; gap: var(--s3); padding: 0; margin: 0 0 var(--s4); }
.legal table { width: 100%; border-collapse: collapse; font-size: var(--fs-small); }
.legal th, .legal td { text-align: left; vertical-align: top; padding: var(--s1) var(--s2); border-bottom: 1px solid var(--line); }
.legal-stand { color: var(--text-soft); margin-top: var(--s5); }
`;
