// Herkunft: alte Website (privat) vite.config.ts (Plugin "legal-markup"), src/legal/alte Website (privat)-legal.ts (Abschnitts-Auswahl).
// Statische Rechtsseiten, mehrsprachig: ALLE Sprachen stehen als data-legal-Blöcke im HTML und lesen
// sich ohne JS (die erste Sprache ist sichtbar, die anderen `hidden`); legal/legal.ts zeigt dann die gewählte.
// Die Texte kommen als Daten (siehe webLab/legal/legal-content.example.ts), hier steht kein Rechtstext.
//
//   legalMarkup({ texts: LEGAL, langs: ["de", "en"], pages: "pages/legal/", hide: { DATENSCHUTZ: [/^Musik/] } })
//
// Die Seite trägt `data-doc="<DOKUMENT>"` (am <body> oder einem Element) und `<!-- legal-content -->` an der Stelle des Textes.
import type { Plugin } from "vite";

export interface LegalText { title: string; html: string }
/** Dokument → Sprache → Text. */
export type LegalTexts = Record<string, Record<string, LegalText>>;

export interface LegalMarkupOptions {
  texts: LegalTexts;
  /** Reihenfolge der Sprachen; die erste ist sichtbar. */
  langs: string[];
  /** Nur Seiten, deren Dateipfad dies enthält. */
  pages?: string;
  /** Je Dokument: Abschnitte (`<h2>`-Überschrift passt auf ein Muster) weglassen, die diese Seite nicht betreffen. */
  hide?: Record<string, RegExp[]>;
  /** Hinweis je Sprache hinter dem Text (z. B. „Übersetzung, maßgeblich ist die deutsche Fassung“). */
  notes?: Record<string, string>;
  /** Platzhalter im HTML. */
  placeholder?: string;
}

/** Entfernt Abschnitte (am `<h2>` getrennt), deren Überschrift auf ein Muster passt. Text vor dem ersten `<h2>` bleibt. */
export function selectSections(html: string, hide: RegExp[] = []): string {
  const [head, ...sections] = html.split("<h2>");
  return [head, ...sections.filter((s) => !hide.some((re) => re.test(s)))].join("<h2>");
}

export function legalBlocks(o: LegalMarkupOptions, doc: string): string {
  return o.langs.map((lang, i) => {
    const t = o.texts[doc]?.[lang];
    if (!t) throw new Error(`legal-markup: kein Text für ${doc}/${lang}`);
    const note = o.notes?.[lang] ? `<p class="legal-note">${o.notes[lang]}</p>` : "";
    return `<div lang="${lang}" data-legal="${lang}"${i === 0 ? "" : " hidden"}>${selectSections(t.html, o.hide?.[doc])}${note}</div>`;
  }).join("");
}

export function legalMarkup(o: LegalMarkupOptions): Plugin {
  const placeholder = o.placeholder ?? "<!-- legal-content -->";
  return {
    name: "legal-markup",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const doc = /data-doc="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
        if (!doc || (o.pages && !ctx.filename.replace(/\\/g, "/").includes(o.pages))) return html;
        return html.replace(placeholder, () => legalBlocks(o, doc));
      },
    },
  };
}
