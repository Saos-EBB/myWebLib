import type { Block } from "./bloecke";

/**
 * Klartext einer Seite für den Suchindex (Port `suchindex`, Modul suche). Reine Funktion: nur Texte, die ein Besucher
 * liest (Titel, Absätze, Legenden, Bildbeschreibungen), keine Pfade, Preise oder Codes. Jeder Textteil in eigener Zeile.
 */
export function suchtext(bloecke: readonly Block[]): string {
  const t: (string | undefined)[] = [];
  for (const b of bloecke) {
    switch (b.typ) {
      case "inhalte.text":
        t.push(b.daten.ueberzeile, b.daten.titel, b.daten.text);
        break;
      case "inhalte.bild":
        t.push(b.daten.alt, b.daten.beschriftung);
        break;
      case "inhalte.galerie":
        t.push(b.daten.ueberzeile, b.daten.titel, b.daten.text);
        for (const x of b.daten.bilder) t.push(x.alt, x.beschriftung);
        break;
      case "inhalte.fakten":
        t.push(b.daten.ueberzeile, b.daten.titel);
        for (const x of b.daten.eintraege) t.push(x.label, x.wert);
        break;
      case "inhalte.speisekarte":
        t.push(b.daten.ueberzeile, b.daten.titel, b.daten.text, b.daten.hinweis);
        for (const a of b.daten.allergene ?? []) t.push(a.label);
        for (const k of b.daten.kategorien) {
          t.push(k.titel, k.text);
          for (const g of k.gerichte) t.push(g.name, g.text, ...(g.tags ?? []));
        }
        break;
      case "inhalte.fotobuehne":
        t.push(b.daten.ueberzeile, b.daten.titel, b.daten.text, b.daten.hinweis);
        for (const x of b.daten.bilder) t.push(x.alt, x.beschriftung);
        break;
      case "inhalte.buehne3d":
        t.push(b.daten.label);
        for (const s of b.daten.schritte) {
          t.push(s.ueberzeile, s.titel, s.text, s.hinweis, ...(s.liste ?? []));
          for (const f of s.fakten ?? []) t.push(f.label, f.wert);
        }
        break;
    }
  }
  return t.filter((x): x is string => !!x && x.trim() !== "").join("\n");
}
