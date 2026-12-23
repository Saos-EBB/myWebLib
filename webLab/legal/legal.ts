// Herkunft: alte Website (privat) pages/legal/legal.ts.
// Zeigt auf einer statischen Rechtsseite nur den Sprachblock der gewählten Sprache. Alle Sprachen
// stehen schon im HTML (vite-plugins/legal-markup.ts), ohne JS bleibt die erste lesbar.
// Die Sprachwahl liefert die Seite (z. B. web-kit createI18n: currentLang, LANG_EVENT).

export interface LegalPageOptions {
  /** Aktuelle Sprache. */
  currentLang(): string;
  /** Ereignisname, der bei Sprachwechsel auf document feuert (web-kit: LANG_EVENT). */
  langEvent: string;
  /** Seitentitel je Dokument und Sprache; Zusatz hinter dem Titel optional. */
  titles?: Record<string, Record<string, string>>;
  titleSuffix?: string;
}

export function initLegalPage(o: LegalPageOptions): void {
  const show = () => {
    const lang = o.currentLang();
    document.querySelectorAll<HTMLElement>("[data-legal]").forEach((el) => { el.hidden = el.dataset.legal !== lang; });
    const title = o.titles?.[document.body.dataset.doc ?? ""]?.[lang];
    if (title) document.title = o.titleSuffix ? `${title} — ${o.titleSuffix}` : title;
  };
  document.addEventListener(o.langEvent, show);
  show();
}
