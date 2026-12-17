import PDFDocument from "pdfkit";

/**
 * Rechnung als PDF (A4, Standardschrift Helvetica, ohne eingebettete Fonts). Aus den unveränderlichen Daten der
 * Rechnung erzeugt, darum jederzeit gleich wieder erzeugbar und nicht gespeichert.
 * Vorbild: skeletons/s3-shop/backend/src/modules/core/shop/shop-invoice-pdf.ts.
 * RECHTLICH OFFEN, VOR VERKAUF PRÜFEN: Pflichtangaben (§ 11 UStG AT / § 14 UStG DE).
 */

export interface PdfPosition {
  readonly bezeichnung: string;
  readonly menge: number;
  readonly einzelBruttoCent: number;
  readonly steuersatz: number;
  readonly bruttoCent: number;
  readonly steuerCent: number;
}

export interface PdfDaten {
  readonly art: "rechnung" | "storno";
  readonly nummer: string;
  /** Bei Storno: die stornierte Rechnung. */
  readonly bezugNummer?: string;
  readonly datum: string;
  readonly faellig: string;
  readonly firma: { readonly name: string; readonly adresse: string; readonly uid?: string; readonly email?: string };
  readonly empfaenger: { readonly name: string; readonly adresse: string };
  readonly positionen: readonly PdfPosition[];
  /** Zusatztexte nur für den Lieferschein (Config `lieferschein`, `{email}` schon eingesetzt). */
  readonly lieferschein?: { readonly schlusssatz?: string; readonly hinweis?: string };
  readonly nettoCent: number;
  readonly steuerCent: number;
  readonly bruttoCent: number;
  readonly waehrung: string;
  /** Kleinunternehmer (U-s3b): Hinweistext statt Umsatzsteuer; ohne Spalte USt und ohne Netto-/USt-Zeilen. */
  readonly steuerhinweis?: string;
}

export function betrag(cent: number, waehrung: string): string {
  return new Intl.NumberFormat("de-AT", { style: "currency", currency: waehrung }).format(cent / 100);
}

export const datumDe = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

/** `komprimieren: false` nur für Tests (Text im PDF lesbar). */
export function rechnungPdf(d: PdfDaten, opt: { komprimieren?: boolean } = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 56, compress: opt.komprimieren ?? true, info: { Title: `${d.art === "storno" ? "Storno" : "Rechnung"} ${d.nummer}`, Author: d.firma.name } });
  const teile: Buffer[] = [];
  doc.on("data", (b: Buffer) => teile.push(b));
  const fertig = new Promise<Buffer>((ok, nein) => { doc.on("end", () => ok(Buffer.concat(teile))); doc.on("error", nein); });

  const links = 56, breite = doc.page.width - 112;
  doc.font("Helvetica-Bold").fontSize(14).text(d.firma.name);
  doc.font("Helvetica").fontSize(9).text(d.firma.adresse);
  if (d.firma.uid) doc.text(`UID: ${d.firma.uid}`);
  if (d.firma.email) doc.text(d.firma.email);
  doc.moveDown(2);
  doc.fontSize(10).text(d.empfaenger.name);
  if (d.empfaenger.adresse) doc.text(d.empfaenger.adresse);
  doc.moveDown(2);
  doc.font("Helvetica-Bold").fontSize(16).text(`${d.art === "storno" ? "Stornorechnung" : "Rechnung"} ${d.nummer}`);
  doc.font("Helvetica").fontSize(10);
  if (d.bezugNummer) doc.text(`Storno zu Rechnung ${d.bezugNummer}`);
  doc.text(`Rechnungsdatum: ${datumDe(d.datum)}`);
  if (d.art === "rechnung") doc.text(`Zahlbar bis: ${datumDe(d.faellig)}`);
  doc.moveDown();

  // Tabelle: Bezeichnung | Menge | Einzelpreis | USt | Gesamt (Kleinunternehmer: ohne USt)
  const ku = !!d.steuerhinweis;
  const spalten = ku
    ? [links, links + breite * 0.55, links + breite * 0.68, links + breite * 0.84]
    : [links, links + breite * 0.5, links + breite * 0.6, links + breite * 0.77, links + breite * 0.85];
  const zeile = (werte: string[], fett = false) => {
    const y = doc.y;
    doc.font(fett ? "Helvetica-Bold" : "Helvetica");
    werte.forEach((w, i) => {
      const x = spalten[i]!;
      const bis = i + 1 < spalten.length ? spalten[i + 1]! - 6 : links + breite;
      doc.text(w, x, y, { width: bis - x, align: i === 0 ? "left" : "right" });
    });
    doc.x = links;
    doc.moveDown(0.3);
  };
  if (ku) {
    zeile(["Bezeichnung", "Menge", "Einzelpreis", "Gesamt"], true);
    for (const p of d.positionen) zeile([p.bezeichnung, String(p.menge), betrag(p.einzelBruttoCent, d.waehrung), betrag(p.bruttoCent, d.waehrung)]);
    doc.moveDown();
    zeile(["Gesamtbetrag", "", "", betrag(d.bruttoCent, d.waehrung)], true);
    doc.moveDown();
    doc.font("Helvetica").fontSize(9).text(d.steuerhinweis!, links, doc.y, { width: breite });
    doc.end();
    return fertig;
  }
  zeile(["Bezeichnung", "Menge", "Einzelpreis", "USt", "Gesamt"], true);
  for (const p of d.positionen) {
    zeile([p.bezeichnung, String(p.menge), betrag(p.einzelBruttoCent, d.waehrung), `${p.steuersatz} %`, betrag(p.bruttoCent, d.waehrung)]);
  }
  doc.moveDown();

  // Steuer je Satz
  const saetze = new Map<number, { brutto: number; steuer: number }>();
  for (const p of d.positionen) {
    const s = saetze.get(p.steuersatz) ?? { brutto: 0, steuer: 0 };
    saetze.set(p.steuersatz, { brutto: s.brutto + p.bruttoCent, steuer: s.steuer + p.steuerCent });
  }
  for (const [satz, s] of [...saetze].sort((a, b) => b[0] - a[0])) {
    zeile([`Netto ${satz} %`, "", "", "", betrag(s.brutto - s.steuer, d.waehrung)]);
    zeile([`USt ${satz} %`, "", "", "", betrag(s.steuer, d.waehrung)]);
  }
  zeile(["Gesamt netto", "", "", "", betrag(d.nettoCent, d.waehrung)]);
  zeile(["Gesamt USt", "", "", "", betrag(d.steuerCent, d.waehrung)]);
  zeile(["Gesamtbetrag", "", "", "", betrag(d.bruttoCent, d.waehrung)], true);
  doc.end();
  return fertig;
}

/** Lieferschein aus der Rechnung: Positionen und Mengen, keine Preise. Ohne eigene Nummer, Bezug = Rechnungsnummer. */
export function lieferscheinPdf(d: PdfDaten, opt: { komprimieren?: boolean } = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 56, compress: opt.komprimieren ?? true, info: { Title: `Lieferschein zu ${d.nummer}`, Author: d.firma.name } });
  const teile: Buffer[] = [];
  doc.on("data", (b: Buffer) => teile.push(b));
  const fertig = new Promise<Buffer>((ok, nein) => { doc.on("end", () => ok(Buffer.concat(teile))); doc.on("error", nein); });
  const links = 56, breite = doc.page.width - 112;
  doc.font("Helvetica-Bold").fontSize(14).text(d.firma.name);
  doc.font("Helvetica").fontSize(9).text(d.firma.adresse);
  doc.moveDown(2);
  doc.fontSize(10).text(d.empfaenger.name);
  if (d.empfaenger.adresse) doc.text(d.empfaenger.adresse);
  doc.moveDown(2);
  doc.font("Helvetica-Bold").fontSize(16).text("Lieferschein");
  doc.font("Helvetica").fontSize(10).text(`Zu Rechnung ${d.nummer} vom ${datumDe(d.datum)}`);
  doc.moveDown();
  const zeile = (a: string, b: string, fett = false) => {
    const y = doc.y;
    doc.font(fett ? "Helvetica-Bold" : "Helvetica");
    doc.text(a, links, y, { width: breite * 0.8 - 6 });
    doc.text(b, links + breite * 0.8, y, { width: breite * 0.2, align: "right" });
    doc.x = links;
    doc.moveDown(0.3);
  };
  zeile("Bezeichnung", "Menge", true);
  for (const p of d.positionen) zeile(p.bezeichnung, String(p.menge));
  const l = d.lieferschein;
  if (l?.hinweis || l?.schlusssatz) {
    doc.moveDown(2);
    doc.font("Helvetica").fontSize(9);
    if (l.hinweis) { doc.text(l.hinweis, links, doc.y, { width: breite }); doc.moveDown(); }
    if (l.schlusssatz) doc.font("Helvetica-Bold").fontSize(10).text(l.schlusssatz, links, doc.y, { width: breite });
  }
  doc.end();
  return fertig;
}
