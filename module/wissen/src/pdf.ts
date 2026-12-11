/**
 * PDF-Text lesen mit pdf.js (pdfjs-dist, Apache-2.0).
 * Herkunft: Kopie und Kürzung von module/belege/src/pdf.ts (Module importieren sich nicht), ohne Anhänge/XML.
 * Kein Rendern, kein Canvas, nur Text. Das Paket ist ESM-only, dieses CommonJS: dynamischer Import des Legacy-Builds.
 * In Node nutzt pdf.js keinen Worker-Thread. Das Dokument ist unvertrauenswürdig: kein XFA, kein eval, Seiten und Text begrenzt.
 */

const MAX_SEITEN = 100;
export const MAX_TEXT = 500_000;

export async function lesePdfText(bytes: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // Kopie: pdf.js gibt den Puffer an den (Fake-)Worker ab
    useSystemFonts: false, disableFontFace: true, verbosity: 0,
    enableXfa: false, ...({ isEvalSupported: false } as object),
  });
  const doc = await task.promise;
  try {
    let text = "";
    for (let i = 1; i <= Math.min(doc.numPages, MAX_SEITEN) && text.length < MAX_TEXT; i++) {
      const seite = await doc.getPage(i);
      const inhalt = await seite.getTextContent();
      for (const t of inhalt.items) if ("str" in t) text += t.str + (t.hasEOL ? "\n" : " ");
      text += "\n\n";
    }
    return text.trim().slice(0, MAX_TEXT);
  } finally {
    await task.destroy();
  }
}
