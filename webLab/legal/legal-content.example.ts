// Beispiel-Datenformat für vite-plugins/legal-markup.ts: Dokument → Sprache → { title, html }.
// Bewusst leer: KEIN Rechtstext. Die echten Texte schreibt/prüft der Betreiber (bzw. ein Jurist) für genau diese Seite.
// Der Datenschutztext ist Code: nur Dienste nennen, die die Seite wirklich lädt (siehe checkliste.md).
import type { LegalTexts } from "../vite-plugins/legal-markup.ts";

export const LEGAL: LegalTexts = {
  IMPRESSUM: {
    de: { title: "Impressum", html: "<h2>Angaben</h2><p>…</p>" },
    en: { title: "Legal notice", html: "<h2>Details</h2><p>…</p>" },
  },
  DATENSCHUTZ: {
    de: { title: "Datenschutzerklärung", html: "<p>…</p><h2>Gespeicherte Einstellungen</h2><p>…</p>" },
    en: { title: "Privacy policy", html: "<p>…</p><h2>Stored settings</h2><p>…</p>" },
  },
};
