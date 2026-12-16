/**
 * PDF lesen mit pdf.js (pdfjs-dist, Apache-2.0): eingebettete Anhänge (Stufe 1) und Textebene (Stufe 2).
 * Kein Rendern, kein Canvas: nur Dokumentstruktur und Text. Das Paket ist ESM-only, dieses CommonJS: dynamischer Import
 * des Legacy-Builds (läuft ohne Browser-APIs). In Node nutzt pdf.js keinen Worker-Thread (Fake-Worker im selben Prozess).
 * Das Dokument ist unvertrauenswürdig: JavaScript im PDF wird nicht ausgeführt,
 * Seiten- und Textmenge sind begrenzt.
 */

const MAX_SEITEN = 20;
export const MAX_TEXT = 20_000;
const MAX_ANHANG = 5 * 1024 * 1024;

/** Dateinamen eingebetteter Rechnungs-XML (Vergleich ohne Groß-/Kleinschreibung). */
const XML_NAMEN = new Set(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);

export interface PdfInhalt {
  /** Inhalt des Rechnungs-XML, falls eingebettet. */
  readonly xml: string | null;
  /** Text der ersten Seiten (leer bei Scan). */
  readonly text: string;
}

/** Lädt pdf.js schon beim Laden des Moduls: der erste Import blockiert die Event-Loop spürbar (Lastschutz meldet sonst 503). */
void import("pdfjs-dist/legacy/build/pdf.mjs").catch(() => undefined);

export async function lesePdf(bytes: Buffer): Promise<PdfInhalt> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // Kopie: pdf.js gibt den Puffer an den (Fake-)Worker ab
    useSystemFonts: false, disableFontFace: true, verbosity: 0,
    // Kein XFA-Scripting. pdf.js 6 nutzt kein eval mehr (`isEvalSupported` wirkungslos, nur als Absicherung für ältere Builds).
    enableXfa: false, ...({ isEvalSupported: false } as object),
  });
  const doc = await task.promise;
  try {
    let xml: string | null = null;
    // pdf.js 6: Map Schlüssel → Metadaten, der Inhalt kommt erst auf Nachfrage.
    const anhaenge = await doc.getAttachments();
    for (const [id, a] of anhaenge ?? []) {
      if (!XML_NAMEN.has(String(a.filename ?? "").toLowerCase())) continue;
      const inhalt = a.content ?? (await doc.getAttachmentContent(id));
      if (inhalt && inhalt.length <= MAX_ANHANG) { xml = Buffer.from(inhalt).toString("utf8"); break; }
    }
    if (xml !== null) return { xml, text: "" };
    let text = "";
    for (let i = 1; i <= Math.min(doc.numPages, MAX_SEITEN) && text.length < MAX_TEXT; i++) {
      const seite = await doc.getPage(i);
      const inhalt = await seite.getTextContent();
      for (const t of inhalt.items) if ("str" in t) text += t.str + (t.hasEOL ? "\n" : " ");
      text += "\n";
    }
    return { xml: null, text: text.trim().slice(0, MAX_TEXT) };
  } finally {
    await task.destroy();
  }
}
